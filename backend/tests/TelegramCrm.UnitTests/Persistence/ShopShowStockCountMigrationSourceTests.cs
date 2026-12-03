namespace TelegramCrm.UnitTests.Persistence;

/// <summary>
/// Source contract for the wave-2 <c>Tenants.ShowStockCount</c> column.
/// </summary>
/// <remarks>
/// <para>
/// <c>dotnet-ef</c> is not installed on this VM, so the generated SQL cannot be scripted and diffed here. The
/// migration source is asserted instead — it is the thing EF would generate the SQL from, and it is the file
/// that a reviewer reads: one <c>AddColumn</c>, <c>boolean</c>, <c>NOT NULL</c>, with
/// <c>defaultValue: false</c> so PostgreSQL back-fills existing tenants; no <c>UpdateData</c> back-fill, no
/// <c>AlterColumn</c>, no <c>DropDefaultValue</c> follow-up (each would mean the column was altered after the
/// fact rather than added with its final shape), and a <c>Down()</c> that drops exactly that column.
/// </para>
/// <para>
/// This is deliberately a <b>source contract</b>, not a behaviour test: it fails if someone hand-edits the
/// migration into a data rewrite or a two-step schema change. The applied-schema result is covered separately
/// by <c>Wave2PreparedShareTests.ShowStockCount_DefaultsFalse_InBothReads_AndPatchFlipsThem</c> against the
/// real database.
/// </para>
/// </remarks>
public sealed class ShopShowStockCountMigrationSourceTests
{
    private const string _columnName = "name: \"ShowStockCount\"";
    private const string _tableName = "table: \"Tenants\"";

    [Fact]
    public void AddShopShowStockCountMigration_AddsExactlyOneNonNullableBoolean_WithAFalseDefault()
    {
        var up = MethodBody(ReadMigrationSource(), "Up");

        Assert.Equal(1, CountOccurrences(up, "AddColumn"));
        Assert.Contains(_columnName, up, StringComparison.Ordinal);
        Assert.Contains(_tableName, up, StringComparison.Ordinal);
        Assert.Contains("type: \"boolean\"", up, StringComparison.Ordinal);
        Assert.Contains("nullable: false", up, StringComparison.Ordinal);
        Assert.Contains("defaultValue: false", up, StringComparison.Ordinal);
    }

    [Fact]
    public void AddShopShowStockCountMigration_DoesNotRewriteDataOrAlterTheColumn()
    {
        var up = MethodBody(ReadMigrationSource(), "Up");

        // A data back-fill (UpdateData / raw Sql) would mean the DEFAULT is not the source of truth; an
        // AlterColumn or DropDefaultValue pair would mean the column was added in one shape and changed later.
        foreach (var forbidden in new[] { "UpdateData", "AlterColumn", "DropDefaultValue", "DropColumn", "Sql(" })
        {
            Assert.DoesNotContain(forbidden, up, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void AddShopShowStockCountMigration_DownDropsTheSameColumn()
    {
        var source = ReadMigrationSource();
        var down = MethodBody(source, "Down");

        Assert.Equal(1, CountOccurrences(down, "DropColumn"));
        Assert.Contains(_columnName, down, StringComparison.Ordinal);
        Assert.Contains(_tableName, down, StringComparison.Ordinal);
        Assert.DoesNotContain("AddColumn", down, StringComparison.Ordinal);
    }

    /// <summary>
    /// Reads the one <c>*_AddShopShowStockCount.cs</c> file from the Infrastructure migrations folder. The
    /// pattern deliberately cannot match the matching <c>*.Designer.cs</c>.
    /// </summary>
    private static string ReadMigrationSource()
    {
        var migrationsDirectory = Path.Combine(
            FindBackendRoot(),
            "src",
            "TelegramCrm.Infrastructure",
            "Persistence",
            "Migrations");

        var candidates = Directory.GetFiles(migrationsDirectory, "*_AddShopShowStockCount.cs");

        Assert.True(
            candidates.Length == 1,
            $"Expected exactly one *_AddShopShowStockCount.cs migration in '{migrationsDirectory}', " +
            $"found {candidates.Length}: {string.Join(", ", candidates)}");

        return File.ReadAllText(candidates[0]);
    }

    /// <summary>Walks up from the test binary until it finds <c>TelegramCrm.sln</c> (the backend root).</summary>
    private static string FindBackendRoot()
    {
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            if (File.Exists(Path.Combine(directory.FullName, "TelegramCrm.sln")))
            {
                return directory.FullName;
            }
        }

        throw new InvalidOperationException(
            $"Could not find TelegramCrm.sln above '{AppContext.BaseDirectory}'; this source contract must run " +
            "from a backend source checkout, not from a copied test binary.");
    }

    /// <summary>Text of one migration method, from its signature up to the next method (or the end of file).</summary>
    private static string MethodBody(string source, string methodName)
    {
        var signature = $"protected override void {methodName}(MigrationBuilder migrationBuilder)";
        var start = source.IndexOf(signature, StringComparison.Ordinal);

        Assert.True(start >= 0, $"The migration source has no '{methodName}(MigrationBuilder ...)' method.");

        var end = methodName switch
        {
            "Up" => source.IndexOf(
                "protected override void Down(MigrationBuilder migrationBuilder)",
                start + signature.Length,
                StringComparison.Ordinal),
            _ => source.Length,
        };

        return end < 0 ? source[start..] : source[start..end];
    }

    private static int CountOccurrences(string text, string value)
    {
        var count = 0;
        var index = 0;

        while ((index = text.IndexOf(value, index, StringComparison.Ordinal)) >= 0)
        {
            count++;
            index += value.Length;
        }

        return count;
    }
}
