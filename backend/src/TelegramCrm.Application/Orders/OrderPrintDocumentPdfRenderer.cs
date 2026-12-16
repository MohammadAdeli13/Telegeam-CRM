using System.Globalization;
using QuestPDF.Fluent;
using QuestPDF.Helpers;
using QuestPDF.Infrastructure;

namespace TelegramCrm.Application.Orders;

/// <summary>
/// Renders a print document as a PDF byte array from the same <see cref="OrderPrintDataDto"/> the HTML
/// renderer consumes (ADR-0022, v0.4.1-contract §C).
/// </summary>
/// <remarks>
/// <para>
/// QuestPDF and Skia draw the document; every string and every number comes from
/// <see cref="PrintDocumentText"/>, the same helper the HTML renderer uses, so the two formats carry
/// identical wording in identical order — the PDF is a second <em>rendering</em> of one content model, not
/// a second content model.
/// </para>
/// <para>
/// Determinism (contract C.7, ADR-0022 R1): the document metadata timestamps are pinned to the order's own
/// timestamp and nothing else time-dependent or random is emitted, so two renders of the same input are
/// byte-identical. The bytes are <em>not</em> stable across QuestPDF patch bumps — the committed fixtures
/// are regenerated only in a PR that also amends ADR-0022, while the in-run determinism assertion is
/// version independent.
/// </para>
/// <para>
/// Nothing here reaches the network or the file system: the shop logo is an HTTPS URL and is deliberately
/// omitted from the PDF (a server-side render must not mount an SSRF surface on merchant-supplied media),
/// the typeface is embedded (<see cref="Print.PrintFonts"/>).
/// </para>
/// </remarks>
public sealed class OrderPrintDocumentPdfRenderer : IOrderPrintDocumentPdfRenderer
{
    private const float _thermalWidthMm = 80f;

    /// <summary>ADR-0022 Q2: the thermal roll is a fixed 200 mm ticket, it does not flow to content height.</summary>
    private const float _thermalHeightMm = 200f;

    private static readonly Color _ink = Color.FromHex("#111111");
    private static readonly Color _muted = Color.FromHex("#4B5563");
    private static readonly Color _rule = Color.FromHex("#D1D5DB");
    private static readonly Color _ruleSoft = Color.FromHex("#E5E7EB");
    private static readonly Color _headerFill = Color.FromHex("#F3F4F6");

    /// <summary>
    /// Renders the document. <paramref name="docType"/>, <paramref name="paperSize"/> and
    /// <paramref name="lang"/> must already be validated and normalised by the caller
    /// (<see cref="PrintDocumentValidator"/>); unknown values fall back to the invoice / A4 / Persian layout,
    /// exactly like <see cref="OrderPrintDocumentRenderer"/>.
    /// </summary>
    public byte[] Render(OrderPrintDataDto data, string docType, string paperSize, string lang)
    {
        Print.PrintFonts.EnsureAvailable();

        var normalizedDocType = NormalizeDocType(docType);
        var thermal = string.Equals(paperSize, PrintDocumentOptions.PaperThermal, StringComparison.OrdinalIgnoreCase);
        var isPersian = !string.Equals(lang, PrintDocumentOptions.LangEn, StringComparison.OrdinalIgnoreCase);
        var labels = isPersian ? PrintDocumentLabels.Persian : PrintDocumentLabels.English;
        var stamp = data.Orders.Count > 0 ? data.Orders[0].PlacedAtUtc : DateTimeOffset.UnixEpoch;
        var document = Document.Create(container =>
        {
            foreach (var order in data.Orders)
            {
                if (normalizedDocType is PrintDocumentOptions.DocTypeInvoice or PrintDocumentOptions.DocTypeBoth)
                {
                    ComposeInvoice(container, data.Shop, order, labels, isPersian, thermal);
                }

                if (normalizedDocType is PrintDocumentOptions.DocTypeLabel or PrintDocumentOptions.DocTypeBoth)
                {
                    ComposeLabel(container, data.Shop, order, labels, isPersian, thermal);
                }
            }
        });

        return document
            .WithMetadata(new DocumentMetadata
            {
                Title = DocumentTitle(data, normalizedDocType, labels),
                Author = data.Shop.Name,
                Creator = "telegram-crm",
                Producer = "telegram-crm",
                Language = isPersian ? "fa" : "en",
                CreationDate = stamp,
                ModifiedDate = stamp,
            })
            .WithSettings(new DocumentSettings { CompressDocument = true })
            .GeneratePdf();
    }

    private static string DocumentTitle(OrderPrintDataDto data, string docType, PrintDocumentLabels labels)
    {
        var documentType = docType == PrintDocumentOptions.DocTypeLabel ? labels.ShippingLabel : labels.Invoice;
        var first = data.Orders.Count > 0 ? $" #{data.Orders[0].OrderNumber}" : string.Empty;
        return $"{data.Shop.Name} — {documentType}{first}";
    }

    private static void ComposeInvoice(
        IDocumentContainer container,
        PrintShopDto shop,
        PrintOrderDto order,
        PrintDocumentLabels labels,
        bool isPersian,
        bool thermal)
    {
        container.Page(page =>
        {
            PageSetup(page, thermal, isPersian);

            page.Content().Column(column =>
            {
                column.Spacing(thermal ? 2f : 4f);

                // Header: shop identity on the start side, document metadata on the end side.
                column.Item().Row(row =>
                {
                    row.RelativeItem().Column(brand =>
                    {
                        brand.Item().Text(shop.Name).FontSize(thermal ? 11f : 15f).Bold().FontColor(_ink);
                        brand.Item().Text(labels.Invoice).FontSize(thermal ? 7f : 9f).FontColor(_muted);
                    });

                    row.RelativeItem().Column(meta =>
                    {
                        MetaLine(meta, labels.OrderNumber, PrintDocumentText.OrderNumber(order.OrderNumber, isPersian), isPersian, thermal);
                        MetaLine(meta, labels.OrderDate, PrintDocumentText.Date(order.PlacedAtUtc, isPersian), isPersian, thermal);
                        MetaLine(meta, labels.PaymentMethod, order.PaymentMethod, isPersian, thermal);
                        MetaLine(meta, labels.PaymentStatus, order.PaymentStatus, isPersian, thermal);
                    });
                });

                column.Item().LineHorizontal(0.8f).LineColor(_rule);

                // Parties: seller, buyer, recipient — the same three blocks the HTML document shows.
                column.Item().Row(row =>
                {
                    row.RelativeItem().Element(box => Party(box, labels.Seller, shop.Name, shop.Phone, shop.Address, null, thermal));
                    row.ConstantItem(thermal ? 2f : 3f, Unit.Millimetre);
                    row.RelativeItem().Element(box => Party(box, labels.Buyer, order.CustomerName, null, null, null, thermal));
                    row.ConstantItem(thermal ? 2f : 3f, Unit.Millimetre);
                    row.RelativeItem().Element(box => Party(
                        box,
                        labels.Recipient,
                        order.RecipientName ?? order.CustomerName,
                        order.RecipientPhone,
                        JoinAddress(order),
                        order.ShippingPostalCode is { Length: > 0 } postal ? $"{labels.PostalCode} {postal}" : null,
                        thermal));
                });

                column.Item().Element(items => ItemsTable(items, order, labels, isPersian, thermal));

                column.Item().Element(totals => Totals(totals, order, labels, isPersian, thermal));

                if (order.CustomerNote is { Length: > 0 } note)
                {
                    column.Item().Element(box => Note(box, labels.CustomerNote, note, thermal));
                }
            });
        });
    }

    private static void ComposeLabel(
        IDocumentContainer container,
        PrintShopDto shop,
        PrintOrderDto order,
        PrintDocumentLabels labels,
        bool isPersian,
        bool thermal)
    {
        container.Page(page =>
        {
            PageSetup(page, thermal, isPersian);

            page.Content().Column(column =>
            {
                column.Spacing(thermal ? 2f : 4f);

                column.Item().Row(row =>
                {
                    row.RelativeItem().Text(labels.ShippingLabel).FontSize(thermal ? 9f : 13f).Bold().FontColor(_ink);
                    row.ConstantItem(thermal ? 28f : 40f, Unit.Millimetre)
                        .AlignTrailing(isPersian)
                        .Text(PrintDocumentText.OrderNumber(order.OrderNumber, isPersian))
                        .FontSize(thermal ? 9f : 13f)
                        .Bold()
                        .FontColor(_ink);
                });

                column.Item().LineHorizontal(1f).LineColor(_ink);

                LabelBlock(column, labels.From, shop.Name, shop.Phone, shop.Address, thermal);

                column.Item().PaddingVertical(thermal ? 1f : 2f).LineHorizontal(0.8f).LineColor(_rule).LineDashPattern([2f, 2f], Unit.Point);

                LabelBlock(
                    column,
                    labels.To,
                    order.RecipientName ?? order.CustomerName,
                    order.RecipientPhone,
                    JoinAddress(order),
                    thermal);

                // v0.7.0 §3.4: a parcel carrying a variant line lists its contents on the label itself;
                // a variant-less label stays byte-identical to its pre-variant output.
                if (order.Items.Any(item => !string.IsNullOrWhiteSpace(item.VariantLabel)))
                {
                    foreach (var item in order.Items)
                    {
                        column.Item()
                            .Text($"{PrintDocumentText.ItemTitle(item)} ×{PrintDocumentText.Number(item.Quantity, isPersian)}")
                            .FontSize(thermal ? 8f : 10f)
                            .FontColor(_ink);
                    }
                }

                column.Item().PaddingTop(thermal ? 2f : 4f).Row(row =>
                {
                    if (order.ShippingPostalCode is { Length: > 0 } postal)
                    {
                        FooterValue(row, labels.PostalCode, postal, thermal);
                    }

                    if (order.TrackingCode is { Length: > 0 } tracking)
                    {
                        FooterValue(row, labels.TrackingCode, tracking, thermal);
                    }

                    if (order.ShippingMethodName is { Length: > 0 } method)
                    {
                        FooterValue(row, labels.ShippingMethod, method, thermal);
                    }
                });
            });
        });
    }

    private static void PageSetup(PageDescriptor page, bool thermal, bool isPersian)
    {
        page.Size(thermal
            ? new PageSize(_thermalWidthMm, _thermalHeightMm, Unit.Millimetre)
            : PageSizes.A4);
        page.Margin(thermal ? 4f : 12f, Unit.Millimetre);
        page.PageColor(Colors.White);
        page.DefaultTextStyle(style =>
        {
            var sized = style
                .FontFamily(Print.PrintFonts.Family)
                .FontSize(thermal ? 7.5f : 9.5f)
                .FontColor(_ink)
                .LineHeight(thermal ? 1.35f : 1.45f);

            // Explicit base direction: it drives bidi resolution and the shaping of the Persian joining
            // forms, so a mixed line like «۱۲٬۵۰۰٬۰۰۰ IRR» keeps its currency run where a reader expects it.
            return isPersian ? sized.DirectionFromRightToLeft() : sized.DirectionFromLeftToRight();
        });

        if (isPersian)
        {
            page.ContentFromRightToLeft();
        }
        else
        {
            page.ContentFromLeftToRight();
        }
    }

    private static void MetaLine(
        ColumnDescriptor column,
        string caption,
        string? value,
        bool isPersian,
        bool thermal)
    {
        column.Item().Text(text =>
        {
            text.Span($"{caption}: ").FontSize(thermal ? 6.5f : 8f).FontColor(_muted);
            text.Span(value ?? string.Empty).FontSize(thermal ? 7f : 8.5f).Bold().FontColor(_ink);
        });
    }

    private static void Party(
        IContainer container,
        string caption,
        string? name,
        string? phone,
        string? address,
        string? extra,
        bool thermal)
    {
        container
            .Border(0.6f)
            .BorderColor(_ruleSoft)
            .Padding(thermal ? 1.5f : 2.5f)
            .Column(column =>
            {
                column.Spacing(0.8f);
                column.Item().Text(caption).FontSize(thermal ? 6.5f : 8f).Bold().FontColor(_muted);

                if (!string.IsNullOrWhiteSpace(name))
                {
                    column.Item().Text(name).FontSize(thermal ? 7.5f : 9f).Bold().FontColor(_ink);
                }

                if (!string.IsNullOrWhiteSpace(phone))
                {
                    column.Item().Text(phone).FontSize(thermal ? 7f : 8.5f).FontColor(_ink);
                }

                if (!string.IsNullOrWhiteSpace(address))
                {
                    column.Item().Text(address).FontSize(thermal ? 7f : 8.5f).FontColor(_ink);
                }

                if (!string.IsNullOrWhiteSpace(extra))
                {
                    column.Item().Text(extra).FontSize(thermal ? 7f : 8.5f).FontColor(_ink);
                }
            });
    }

    private static void ItemsTable(
        IContainer container,
        PrintOrderDto order,
        PrintDocumentLabels labels,
        bool isPersian,
        bool thermal)
    {
        container.Table(table =>
        {
            table.ColumnsDefinition(columns =>
            {
                columns.ConstantColumn(thermal ? 6f : 8f, Unit.Millimetre);
                columns.RelativeColumn(4f);
                columns.ConstantColumn(thermal ? 11f : 16f, Unit.Millimetre);
                columns.ConstantColumn(thermal ? 20f : 28f, Unit.Millimetre);
                columns.ConstantColumn(thermal ? 22f : 30f, Unit.Millimetre);
            });

            table.Header(header =>
            {
                header.Cell().Element(cell => HeaderCell(cell, thermal)).AlignTrailing(isPersian).Text("#");
                header.Cell().Element(cell => HeaderCell(cell, thermal)).Text(labels.Product);
                header.Cell().Element(cell => HeaderCell(cell, thermal)).AlignTrailing(isPersian).Text(labels.Quantity);
                header.Cell().Element(cell => HeaderCell(cell, thermal)).AlignTrailing(isPersian).Text(labels.UnitPrice);
                header.Cell().Element(cell => HeaderCell(cell, thermal)).AlignTrailing(isPersian).Text(labels.LineTotal);
            });

            var index = 1;
            foreach (var item in order.Items)
            {
                table.Cell().Element(cell => BodyCell(cell, thermal)).Text(index.ToString(CultureInfo.InvariantCulture));
                table.Cell().Element(cell => BodyCell(cell, thermal)).Text(PrintDocumentText.ItemTitle(item));
                table.Cell().Element(cell => BodyCell(cell, thermal)).AlignTrailing(isPersian)
                    .Text(PrintDocumentText.Number(item.Quantity, isPersian));
                table.Cell().Element(cell => BodyCell(cell, thermal)).AlignTrailing(isPersian)
                    .Text(PrintDocumentText.Money(item.UnitPrice, order.Currency, isPersian));
                table.Cell().Element(cell => BodyCell(cell, thermal)).AlignTrailing(isPersian)
                    .Text(PrintDocumentText.Money(item.LineTotal, order.Currency, isPersian));
                index++;
            }
        });
    }

    private static IContainer HeaderCell(IContainer container, bool thermal) =>
        container
            .Background(_headerFill)
            .BorderBottom(0.6f)
            .BorderColor(_rule)
            .PaddingVertical(thermal ? 1f : 1.5f)
            .PaddingHorizontal(thermal ? 1f : 1.5f);

    private static IContainer BodyCell(IContainer container, bool thermal) =>
        container
            .BorderBottom(0.6f)
            .BorderColor(_ruleSoft)
            .PaddingVertical(thermal ? 1f : 1.5f)
            .PaddingHorizontal(thermal ? 1f : 1.5f);

    private static void Totals(
        IContainer container,
        PrintOrderDto order,
        PrintDocumentLabels labels,
        bool isPersian,
        bool thermal)
    {
        // The 80 mm roll gives 72 mm of usable width (page 80 − 2 × 4 mm margin): the block must fit inside it.
        container.Width(thermal ? 71f : 75f, Unit.Millimetre).Table(table =>
        {
            table.ColumnsDefinition(columns =>
            {
                columns.RelativeColumn(3f);
                columns.RelativeColumn(2f);
            });

            TotalRow(table, labels.Subtotal, PrintDocumentText.Money(order.SubtotalAmount, order.Currency, isPersian), isPersian, thermal, false);

            if (order.DiscountAmount > 0)
            {
                var caption = order.CouponCode is { Length: > 0 } code
                    ? $"{labels.Discount} ({code})"
                    : labels.Discount;
                TotalRow(table, caption, PrintDocumentText.Money(order.DiscountAmount, order.Currency, isPersian), isPersian, thermal, false);
            }

            TotalRow(table, labels.Shipping, PrintDocumentText.MoneyOrFree(order.ShippingAmount, order.Currency, isPersian), isPersian, thermal, false);
            TotalRow(table, labels.Total, PrintDocumentText.Money(order.TotalAmount, order.Currency, isPersian), isPersian, thermal, true);
        });
    }

    private static void TotalRow(
        TableDescriptor table,
        string caption,
        string value,
        bool isPersian,
        bool thermal,
        bool grand)
    {
        var style = table.Cell().Element(cell => grand
            ? cell.BorderTop(1f).BorderColor(_ink).PaddingVertical(1.5f).PaddingHorizontal(1f)
            : cell.PaddingVertical(0.8f).PaddingHorizontal(1f));

        if (grand)
        {
            style.Text(caption).Bold().FontSize(thermal ? 8f : 10f);
        }
        else
        {
            style.Text(caption).FontSize(thermal ? 7f : 8.5f).FontColor(_muted);
        }

        var valueCell = table.Cell().Element(cell => grand
            ? cell.BorderTop(1f).BorderColor(_ink).PaddingVertical(1.5f).PaddingHorizontal(1f)
            : cell.PaddingVertical(0.8f).PaddingHorizontal(1f)).AlignTrailing(isPersian);

        if (grand)
        {
            valueCell.Text(value).Bold().FontSize(thermal ? 8f : 10f);
        }
        else
        {
            valueCell.Text(value).FontSize(thermal ? 7f : 8.5f);
        }
    }

    private static void Note(IContainer container, string caption, string note, bool thermal)
    {
        container
            .Border(0.6f)
            .BorderColor(_ruleSoft)
            .Padding(thermal ? 1.5f : 2f)
            .Text(text =>
            {
                text.Span($"{caption}: ").Bold().FontSize(thermal ? 7f : 8.5f);
                text.Span(note).FontSize(thermal ? 7f : 8.5f);
            });
    }

    private static void LabelBlock(
        ColumnDescriptor column,
        string caption,
        string? name,
        string? phone,
        string? address,
        bool thermal)
    {
        column.Item().Text(caption).FontSize(thermal ? 7f : 9f).Bold().FontColor(_muted);
        column.Item().Text(name ?? "—").FontSize(thermal ? 12f : 17f).Bold().FontColor(_ink);

        if (!string.IsNullOrWhiteSpace(phone))
        {
            column.Item().Text(phone).FontSize(thermal ? 9f : 12f).FontColor(_ink);
        }

        if (!string.IsNullOrWhiteSpace(address))
        {
            column.Item().Text(address).FontSize(thermal ? 8f : 11f).FontColor(_ink);
        }
    }

    private static void FooterValue(RowDescriptor row, string caption, string value, bool thermal)
    {
        row.RelativeItem().Text(text =>
        {
            text.Span($"{caption}: ").FontSize(thermal ? 6.5f : 8f).FontColor(_muted);
            text.Span(value).FontSize(thermal ? 7f : 8.5f).Bold().FontColor(_ink);
        });
    }

    private static string JoinAddress(PrintOrderDto order) =>
        string.Join("، ", new[] { order.ShippingProvince, order.ShippingCity, order.ShippingAddress }
            .Where(part => !string.IsNullOrWhiteSpace(part)));

    private static string NormalizeDocType(string? docType) => docType?.ToLowerInvariant() switch
    {
        PrintDocumentOptions.DocTypeLabel => PrintDocumentOptions.DocTypeLabel,
        PrintDocumentOptions.DocTypeBoth => PrintDocumentOptions.DocTypeBoth,
        _ => PrintDocumentOptions.DocTypeInvoice,
    };
}

/// <summary>
/// Physical alignment of the trailing edge: on a right-to-left page the trailing edge is the left one.
/// Kept explicit so a numeric column lands where a Persian reader expects it instead of inheriting the
/// page direction.
/// </summary>
internal static class PrintPdfAlignment
{
    public static IContainer AlignTrailing(this IContainer container, bool isPersian) =>
        isPersian ? container.AlignLeft() : container.AlignRight();
}

