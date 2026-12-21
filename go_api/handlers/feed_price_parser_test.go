package handlers

import (
	"fmt"
	"strings"
	"testing"
)

func buildNov2026MonthlyTable() [][]string {
	tbl := [][]string{
		{"Nov -26", "", "", "", ""},
		{"Date", "LM", "PLM", "GM", "CM"},
	}
	type dayRange struct {
		start, end     int
		lm, plm, gm, cm int
	}
	ranges := []dayRange{
		{1, 1, 2770, 2780, 2700, 3220},
		{2, 8, 2920, 2930, 2850, 3370},
		{9, 15, 2770, 2780, 2850, 3370},
		{16, 22, 3040, 3050, 2850, 3370},
		{23, 29, 3140, 3150, 2950, 3550},
		{30, 30, 3200, 3210, 2950, 3550},
	}
	for _, r := range ranges {
		for d := r.start; d <= r.end; d++ {
			tbl = append(tbl, []string{
				fmt.Sprintf("%d-Nov", d),
				fmt.Sprintf("%d", r.lm),
				fmt.Sprintf("%d", r.plm),
				fmt.Sprintf("%d", r.gm),
				fmt.Sprintf("%d", r.cm),
			})
		}
	}
	tbl = append(tbl,
		[]string{"", "", "", "", ""},
		[]string{"AVG.", "89060", "89360", "86150", "102390"},
		[]string{"Per Bag", "2968.667", "2978.667", "2871.667", "3413.000"},
		[]string{"Per KG", "39.582", "39.716", "38.289", "45.507"},
	)
	return tbl
}

func TestParseFeedPriceSheet_MonthlyDailyGrid_Nov2026(t *testing.T) {
	perKgMirror := [][]string{
		{"Per KG", "", "", ""},
		{"LM", "PLM", "GM", "CM"},
	}
	for d := 1; d <= 30; d++ {
		perKgMirror = append(perKgMirror, []string{"38.933", "39.067", "38.000", "44.933"})
	}

	tables := [][][]string{perKgMirror, buildNov2026MonthlyTable()}
	lines := []string{"Nov -26", "Per KG"}

	sheet, err := ParseFeedPriceSheetFromTablesAndLines(tables, lines, 0, 0, "PHOTO-2026-12-14-01-43-08.jpg")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if sheet.SheetType != "MONTHLY_DAILY_GRID" {
		t.Fatalf("expected MONTHLY_DAILY_GRID, got %s", sheet.SheetType)
	}
	if sheet.StartDate != "2026-11-01" || sheet.EndDate != "2026-11-30" || sheet.PriceDate != "2026-11-30" {
		t.Fatalf("unexpected date range: start=%s end=%s price=%s", sheet.StartDate, sheet.EndDate, sheet.PriceDate)
	}
	if sheet.DaysCount != 30 {
		t.Fatalf("expected 30 days, got %d", sheet.DaysCount)
	}
	if len(sheet.Entries) != 120 {
		t.Fatalf("expected 120 entries (30 days x 4 feeds), got %d", len(sheet.Entries))
	}
	if !sheet.ChecksumOK {
		t.Fatalf("expected ChecksumOK=true, warnings=%v checksums=%+v", sheet.Warnings, sheet.Checksums)
	}
	if sheet.FeedPrices["LAYER MASH"] != 3200 || sheet.FeedPrices["CHICK MASH"] != 3550 {
		t.Fatalf("unexpected latest FeedPrices: %+v", sheet.FeedPrices)
	}
}

func TestParseFeedPriceSheet_MonthlyDailyGrid_ChecksumMismatch(t *testing.T) {
	tbl := buildNov2026MonthlyTable()
	// Corrupt day 1 LM rate from 2770 -> 2780
	tbl[2][1] = "2780"

	sheet, err := ParseFeedPriceSheetFromTablesAndLines([][][]string{tbl}, []string{"Nov -26"}, 2026, 11, "11_01_30_2026.jpeg")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if sheet.ChecksumOK {
		t.Fatalf("expected ChecksumOK=false when day 1 LM is corrupted")
	}
	foundLMWarn := false
	for _, w := range sheet.Warnings {
		if strings.Contains(w, "LAYER MASH") {
			foundLMWarn = true
			break
		}
	}
	if !foundLMWarn {
		t.Fatalf("expected warning mentioning LAYER MASH, got %v", sheet.Warnings)
	}
}

func TestParseFeedPriceSheet_WeeklyCard_Sakthi(t *testing.T) {
	tables := [][][]string{
		{
			{"DATE", "01/Jun/26"},
			{"DAY", "Monday"},
			{"NECC RATE", "5.70 /-"},
			{"Layer Mash", "2500 /-"},
			{"Pre-Layer Mash", "2510 /-"},
			{"Grower Mash", "2550 /-"},
			{"Chick Mash", "3000 /-"},
		},
	}
	lines := []string{"SAKTHI Poultry Feeds", "DATE 01/Jun/26", "NECC RATE 5.70 /-"}

	sheet, err := ParseFeedPriceSheetFromTablesAndLines(tables, lines, 2026, 6, "06_01_2026.jpeg")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if sheet.SheetType != "WEEKLY_CARD" {
		t.Fatalf("expected WEEKLY_CARD, got %s", sheet.SheetType)
	}
	if sheet.Provider != "SAKTHI POULTRY FEEDS" {
		t.Fatalf("expected SAKTHI POULTRY FEEDS, got %q", sheet.Provider)
	}
	if sheet.PriceDate != "2026-06-01" {
		t.Fatalf("expected 2026-06-01, got %s", sheet.PriceDate)
	}
	if sheet.FeedPrices["LAYER MASH"] != 2500 ||
		sheet.FeedPrices["PRE-LAYER MASH"] != 2510 ||
		sheet.FeedPrices["GROWER MASH"] != 2550 ||
		sheet.FeedPrices["CHICK MASH"] != 3000 {
		t.Fatalf("unexpected feed prices: %+v", sheet.FeedPrices)
	}
}

func TestParseFeedPriceSheet_WeeklyCard_Everest(t *testing.T) {
	tables := [][][]string{
		{
			{"DATE", "02.02.26"},
			{"DAY", "Mon Day"},
			{"NECC RATE", "5.25"},
			{"Layer Mash", "2180/-"},
			{"Pre-Layer Mash", "2190/-"},
			{"Grower Mash", "2220/-"},
			{"Chick Mash", "2540/-"},
		},
	}
	lines := []string{"EVEREST FEEDS, NAMAKKAL", "DATE 02.02.26"}

	sheet, err := ParseFeedPriceSheetFromTablesAndLines(tables, lines, 2026, 2, "02_02_2026.jpeg")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if sheet.SheetType != "WEEKLY_CARD" {
		t.Fatalf("expected WEEKLY_CARD, got %s", sheet.SheetType)
	}
	if sheet.Provider != "EVEREST FEEDS" {
		t.Fatalf("expected EVEREST FEEDS, got %q", sheet.Provider)
	}
	if sheet.PriceDate != "2026-02-02" {
		t.Fatalf("expected 2026-02-02, got %s", sheet.PriceDate)
	}
	if sheet.FeedPrices["LAYER MASH"] != 2180 ||
		sheet.FeedPrices["PRE-LAYER MASH"] != 2190 ||
		sheet.FeedPrices["GROWER MASH"] != 2220 ||
		sheet.FeedPrices["CHICK MASH"] != 2540 {
		t.Fatalf("unexpected feed prices: %+v", sheet.FeedPrices)
	}
}

func TestOverlayPreviewFeedEntries(t *testing.T) {
	val := &FeedPriceValidationResult{
		Rows: []FeedPriceValidationRow{
			{TransactionID: 1, TransactionDate: "2026-11-05", ItemName: "LAYER MASH", LedgerRatePerKg: 38.93, Status: "NO_SHEET_RATE"},
			{TransactionID: 2, TransactionDate: "2026-11-23", ItemName: "LAYER MASH", LedgerRatePerKg: 41.87, Status: "NO_SHEET_RATE"},
			{TransactionID: 3, TransactionDate: "2026-11-21", ItemName: "LAYER MASH", LedgerRatePerKg: 44.93, Status: "NO_SHEET_RATE"},
		},
	}
	entries := []FeedPriceEntry{
		{PriceDate: "2026-11-02", ItemName: "LAYER MASH", BagRate: 2920}, // 38.93/kg
		{PriceDate: "2026-11-16", ItemName: "LAYER MASH", BagRate: 3040}, // 40.53/kg
		{PriceDate: "2026-11-23", ItemName: "LAYER MASH", BagRate: 3140}, // 41.87/kg
	}

	OverlayPreviewFeedEntries(val, entries)

	if val.Summary.Aligned != 2 || val.Summary.Mismatch != 1 || val.Summary.NoSheetRate != 0 {
		t.Fatalf("unexpected summary: %+v", val.Summary)
	}
	if val.Rows[0].SheetDate != "2026-11-02" || val.Rows[0].Status != "ALIGNED" {
		t.Fatalf("row 0 unexpected: %+v", val.Rows[0])
	}
	if val.Rows[1].SheetDate != "2026-11-23" || val.Rows[1].Status != "ALIGNED" {
		t.Fatalf("row 1 unexpected: %+v", val.Rows[1])
	}
	if val.Rows[2].SheetDate != "2026-11-16" || val.Rows[2].Status != "MISMATCH" {
		t.Fatalf("row 2 unexpected: %+v", val.Rows[2])
	}
}
