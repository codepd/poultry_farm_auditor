package handlers

import (
	"fmt"
	"math"
	"path/filepath"
	"poultry-farm-api/database"
	"poultry-farm-api/utils"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// FeedPriceEntry represents a single canonical (date, feed_type, bag_rate) row to store in price_history.
type FeedPriceEntry struct {
	PriceDate string  `json:"price_date"`
	ItemName  string  `json:"item_name"`
	BagRate   float64 `json:"bag_rate"`
}

// FeedPriceChecksum captures column-level verification against a monthly daily-grid sheet's footer rows.
type FeedPriceChecksum struct {
	ItemName       string  `json:"item_name"`
	ComputedSum    float64 `json:"computed_sum"`
	SheetSum       float64 `json:"sheet_sum,omitempty"`
	ComputedPerBag float64 `json:"computed_per_bag"`
	SheetPerBag    float64 `json:"sheet_per_bag,omitempty"`
	ComputedPerKg  float64 `json:"computed_per_kg"`
	SheetPerKg     float64 `json:"sheet_per_kg,omitempty"`
	Matched        bool    `json:"matched"`
}

// ParsedFeedPriceSheet is the structured result from parsing either a monthly daily-grid or a weekly rate card.
type ParsedFeedPriceSheet struct {
	SheetType  string              `json:"sheet_type"` // "MONTHLY_DAILY_GRID" or "WEEKLY_CARD"
	Provider   string              `json:"provider,omitempty"`
	StartDate  string              `json:"start_date"`
	EndDate    string              `json:"end_date"`
	PriceDate  string              `json:"price_date"`
	DaysCount  int                 `json:"days_count"`
	Entries    []FeedPriceEntry    `json:"entries"`
	FeedPrices map[string]float64  `json:"feed_prices"` // latest day's bag rates by canonical feed name
	Checksums  []FeedPriceChecksum `json:"checksums,omitempty"`
	ChecksumOK bool                `json:"checksum_ok"`
	Warnings   []string            `json:"warnings,omitempty"`
}

var (
	feedMonthNameMap = map[string]int{
		"JAN": 1, "JANUARY": 1,
		"FEB": 2, "FEBRUARY": 2,
		"MAR": 3, "MARCH": 3,
		"APR": 4, "APRIL": 4,
		"MAY": 5,
		"JUN": 6, "JUNE": 6,
		"JUL": 7, "JULY": 7,
		"AUG": 8, "AUGUST": 8,
		"SEP": 9, "SEPT": 9, "SEPTEMBER": 9,
		"OCT": 10, "OCTOBER": 10,
		"NOV": 11, "NOVEMBER": 11,
		"DEC": 12, "DECEMBER": 12,
	}
	reMonthYear      = regexp.MustCompile(`(?i)\b(JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUN(?:E)?|JUL(?:Y)?|AUG(?:UST)?|SEPT?|SEP(?:TEMBER)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?)\s*[\-/.,']?\s*(\d{2,4})\b`)
	reDayMonth       = regexp.MustCompile(`(?i)^\s*(\d{1,2})\s*[\-/ ]\s*(JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUN(?:E)?|JUL(?:Y)?|AUG(?:UST)?|SEPT?|SEP(?:TEMBER)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?)(?:\s*[\-/ ]\s*(\d{2,4}))?\s*$`)
	reDayOnly        = regexp.MustCompile(`^\s*(\d{1,2})\s*$`)
	reDateDayMonYear = regexp.MustCompile(`(?i)\b(\d{1,2})\s*[\-/ ]\s*(JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUN(?:E)?|JUL(?:Y)?|AUG(?:UST)?|SEPT?|SEP(?:TEMBER)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?)\s*[\-/ ]\s*(\d{2,4})\b`)
	reDateNumeric    = regexp.MustCompile(`\b(\d{1,2})\s*[./\-]\s*(\d{1,2})\s*[./\-]\s*(\d{2,4})\b`)
	reDateISO        = regexp.MustCompile(`\b(20\d{2})-(\d{1,2})-(\d{1,2})\b`)
	reNumber         = regexp.MustCompile(`\d+(?:,\d{2,3})*(?:\.\d+)?`)
	reFileMonthly    = regexp.MustCompile(`(\d{2})_(\d{2})_(\d{2})_(20\d{2})`)
	reFileWeekly     = regexp.MustCompile(`(\d{2})_(\d{2})_(20\d{2})`)
)

// canonicalFeedName maps raw header/label strings to the 4 canonical feed item names.
// Checks PRE-LAYER / PLM before LAYER / LM so "PRE-LAYER" is never misclassified as "LAYER".
func canonicalFeedName(raw string) string {
	upper := strings.ToUpper(strings.TrimSpace(raw))
	if upper == "" {
		return ""
	}
	compact := strings.NewReplacer(" ", "", "-", "", "_", "", ".", "", ":", "", "/", "").Replace(upper)
	switch {
	case strings.Contains(upper, "PRE-LAYER") || strings.Contains(upper, "PRE LAYER") || strings.Contains(compact, "PRELAYER") || compact == "PLM":
		return "PRE-LAYER MASH"
	case strings.Contains(upper, "LAYER MASH") || compact == "LAYER" || compact == "LM":
		return "LAYER MASH"
	case strings.Contains(upper, "GROWER MASH") || compact == "GROWER" || compact == "GM":
		return "GROWER MASH"
	case strings.Contains(upper, "CHICK MASH") || compact == "CHICK" || compact == "CM":
		return "CHICK MASH"
	default:
		return ""
	}
}

func normalizeYear(y int) int {
	if y >= 0 && y < 100 {
		return 2000 + y
	}
	return y
}

func parseFirstNumber(raw string) (float64, bool) {
	m := reNumber.FindString(strings.TrimSpace(raw))
	if m == "" {
		return 0, false
	}
	cleaned := strings.ReplaceAll(m, ",", "")
	val, err := strconv.ParseFloat(cleaned, 64)
	if err != nil {
		return 0, false
	}
	return val, true
}

func detectFeedProvider(lines []string, tables [][][]string) string {
	check := func(s string) string {
		u := strings.ToUpper(s)
		if strings.Contains(u, "SAKTHI") {
			return "SAKTHI POULTRY FEEDS"
		}
		if strings.Contains(u, "EVEREST") {
			return "EVEREST FEEDS"
		}
		return ""
	}
	for _, l := range lines {
		if p := check(l); p != "" {
			return p
		}
	}
	for _, tbl := range tables {
		for _, row := range tbl {
			for _, cell := range row {
				if p := check(cell); p != "" {
					return p
				}
			}
		}
	}
	return ""
}

// ParseFeedPriceSheetFromTextract extracts feed prices from an AWS Textract AnalyzeDocument response,
// supporting both monthly daily-grid screenshots and single-date weekly rate cards.
func ParseFeedPriceSheetFromTextract(resp *utils.TextractAnalyzeResponse, fallbackYear, fallbackMonth int, fileName string) (*ParsedFeedPriceSheet, error) {
	tables, lines := utils.ExtractTextractTablesAndLines(resp)
	return ParseFeedPriceSheetFromTablesAndLines(tables, lines, fallbackYear, fallbackMonth, fileName)
}

// ParseFeedPriceSheetFromTablesAndLines parses extracted tables and lines into a ParsedFeedPriceSheet.
func ParseFeedPriceSheetFromTablesAndLines(tables [][][]string, lines []string, fallbackYear, fallbackMonth int, fileName string) (*ParsedFeedPriceSheet, error) {
	if sheet, ok := tryParseMonthlyDailyGrid(tables, lines, fallbackYear, fallbackMonth, fileName); ok {
		return sheet, nil
	}
	if sheet, ok := tryParseWeeklyRateCard(tables, lines, fallbackYear, fallbackMonth, fileName); ok {
		return sheet, nil
	}
	return nil, fmt.Errorf("could not recognize monthly daily-grid or weekly feed rate card from image")
}

func tryParseMonthlyDailyGrid(tables [][][]string, lines []string, fallbackYear, fallbackMonth int, fileName string) (*ParsedFeedPriceSheet, bool) {
	provider := detectFeedProvider(lines, tables)

	// Infer month/year from document lines or filename as defaults.
	docYear, docMonth := inferMonthYearFromText(lines)
	if (docYear == 0 || docMonth == 0) && fileName != "" {
		base := filepath.Base(fileName)
		if m := reFileMonthly.FindStringSubmatch(base); len(m) == 5 {
			if mm, err := strconv.Atoi(m[1]); err == nil && mm >= 1 && mm <= 12 && docMonth == 0 {
				docMonth = mm
			}
			if yy, err := strconv.Atoi(m[4]); err == nil && yy >= 2020 && yy <= 2035 && docYear == 0 {
				docYear = yy
			}
		}
	}
	if docYear == 0 && fallbackYear >= 2020 && fallbackYear <= 2035 {
		docYear = fallbackYear
	}
	if docMonth == 0 && fallbackMonth >= 1 && fallbackMonth <= 12 {
		docMonth = fallbackMonth
	}

	for _, tbl := range tables {
		if len(tbl) < 6 {
			continue
		}

		// Find header row containing >= 2 canonical feed columns.
		headerRowIdx := -1
		dateColIdx := -1
		type colFeed struct {
			colIdx   int
			itemName string
		}
		var feedCols []colFeed

		for rIdx := 0; rIdx < len(tbl) && rIdx < 4; rIdx++ {
			row := tbl[rIdx]
			var candidateFeeds []colFeed
			candidateDate := -1
			for cIdx, cell := range row {
				cellTrim := strings.TrimSpace(cell)
				if strings.EqualFold(cellTrim, "DATE") && candidateDate == -1 {
					candidateDate = cIdx
					continue
				}
				if canon := canonicalFeedName(cellTrim); canon != "" {
					candidateFeeds = append(candidateFeeds, colFeed{colIdx: cIdx, itemName: canon})
				}
			}
			if len(candidateFeeds) >= 2 {
				headerRowIdx = rIdx
				if candidateDate >= 0 {
					dateColIdx = candidateDate
				} else {
					dateColIdx = 0
				}
				feedCols = candidateFeeds
				// Also inspect title rows above header for month-year (e.g., "Nov -26").
				for tr := 0; tr < rIdx; tr++ {
					ty, tm := inferMonthYearFromText(tbl[tr])
					if ty > 0 && tm > 0 {
						docYear, docMonth = ty, tm
					}
				}
				break
			}
		}

		if headerRowIdx == -1 || len(feedCols) < 2 {
			continue
		}

		// Filter to columns that actually hold bag rates (500..10000), ignoring mirrored "Per KG" columns.
		var bagCols []colFeed
		for _, fc := range feedCols {
			bagCount := 0
			for rIdx := headerRowIdx + 1; rIdx < len(tbl); rIdx++ {
				if fc.colIdx >= len(tbl[rIdx]) {
					continue
				}
				if val, ok := parseFirstNumber(tbl[rIdx][fc.colIdx]); ok && val >= 500 && val <= 10000 {
					bagCount++
				}
			}
			if bagCount >= 5 {
				bagCols = append(bagCols, fc)
			}
		}
		if len(bagCols) < 2 {
			continue
		}

		// Parse daily rows and footer checksum rows.
		type rawDayRow struct {
			day   int
			month int
			year  int
			vals  map[string]float64
		}
		var dayRows []rawDayRow
		sheetSums := map[string]float64{}
		sheetPerBag := map[string]float64{}
		sheetPerKg := map[string]float64{}
		inFooter := false

		for rIdx := headerRowIdx + 1; rIdx < len(tbl); rIdx++ {
			row := tbl[rIdx]
			if dateColIdx >= len(row) {
				continue
			}
			firstCell := strings.TrimSpace(row[dateColIdx])
			firstUpper := strings.ToUpper(firstCell)

			// Detect footer rows by label or large sum values.
			if strings.Contains(firstUpper, "PER BAG") || (strings.Contains(firstUpper, "BAG") && len(dayRows) >= 5) {
				inFooter = true
				for _, fc := range bagCols {
					if fc.colIdx < len(row) {
						if val, ok := parseFirstNumber(row[fc.colIdx]); ok && val >= 500 && val <= 10000 {
							sheetPerBag[fc.itemName] = val
						}
					}
				}
				continue
			}
			if strings.Contains(firstUpper, "PER KG") || (strings.Contains(firstUpper, "KG") && len(dayRows) >= 5) {
				inFooter = true
				for _, fc := range bagCols {
					if fc.colIdx < len(row) {
						if val, ok := parseFirstNumber(row[fc.colIdx]); ok && val >= 5 && val <= 200 {
							sheetPerKg[fc.itemName] = val
						}
					}
				}
				continue
			}
			if strings.Contains(firstUpper, "AVG") || strings.Contains(firstUpper, "TOTAL") || strings.Contains(firstUpper, "SUM") {
				inFooter = true
				for _, fc := range bagCols {
					if fc.colIdx < len(row) {
						if val, ok := parseFirstNumber(row[fc.colIdx]); ok && val > 10000 {
							sheetSums[fc.itemName] = val
						}
					}
				}
				continue
			}

			// Blank label with sum-like numbers (> 10000) is the totals footer row.
			if firstCell == "" && len(dayRows) >= 5 {
				foundLarge := false
				for _, fc := range bagCols {
					if fc.colIdx < len(row) {
						if val, ok := parseFirstNumber(row[fc.colIdx]); ok && val > 10000 {
							sheetSums[fc.itemName] = val
							foundLarge = true
						}
					}
				}
				if foundLarge {
					inFooter = true
				}
				continue
			}

			if inFooter {
				continue
			}

			// Try parsing day (and optional month/year) from date column.
			day, mm, yy := 0, docMonth, docYear
			if m := reDayMonth.FindStringSubmatch(firstCell); len(m) >= 3 {
				if d, err := strconv.Atoi(m[1]); err == nil && d >= 1 && d <= 31 {
					day = d
				}
				if mNum, ok := feedMonthNameMap[strings.ToUpper(m[2])]; ok {
					mm = mNum
					if docMonth == 0 {
						docMonth = mNum
					}
				}
				if len(m) >= 4 && m[3] != "" {
					if yVal, err := strconv.Atoi(m[3]); err == nil {
						yy = normalizeYear(yVal)
						if docYear == 0 {
							docYear = yy
						}
					}
				}
			} else if m := reDayOnly.FindStringSubmatch(firstCell); len(m) == 2 {
				if d, err := strconv.Atoi(m[1]); err == nil && d >= 1 && d <= 31 {
					day = d
				}
			} else {
				continue
			}
			if day == 0 {
				continue
			}

			vals := make(map[string]float64, len(bagCols))
			for _, fc := range bagCols {
				if fc.colIdx >= len(row) {
					continue
				}
				if val, ok := parseFirstNumber(row[fc.colIdx]); ok && val >= 500 && val <= 10000 {
					vals[fc.itemName] = math.Round(val*100) / 100
				}
			}
			if len(vals) == 0 {
				continue
			}
			dayRows = append(dayRows, rawDayRow{day: day, month: mm, year: yy, vals: vals})
		}

		if len(dayRows) < 5 {
			continue
		}

		// Finalize year/month fallback if still missing.
		if docYear == 0 {
			docYear = time.Now().Year()
		}
		if docMonth == 0 {
			return nil, false
		}

		seenDays := map[string]bool{}
		var entries []FeedPriceEntry
		latestByFeed := map[string]float64{}
		sumsByFeed := map[string]float64{}
		countsByFeed := map[string]int{}
		minDate, maxDate := "", ""

		for _, dr := range dayRows {
			y := dr.year
			if y == 0 {
				y = docYear
			}
			m := dr.month
			if m == 0 {
				m = docMonth
			}
			dateStr := fmt.Sprintf("%04d-%02d-%02d", y, m, dr.day)
			// Validate real calendar date (skips e.g. Feb 30).
			if t, err := time.Parse("2006-01-02", dateStr); err != nil || t.Month() != time.Month(m) {
				continue
			}
			seenDays[dateStr] = true
			if minDate == "" || dateStr < minDate {
				minDate = dateStr
			}
			if maxDate == "" || dateStr > maxDate {
				maxDate = dateStr
			}

			for item, rate := range dr.vals {
				entries = append(entries, FeedPriceEntry{
					PriceDate: dateStr,
					ItemName:  item,
					BagRate:   rate,
				})
				sumsByFeed[item] += rate
				countsByFeed[item]++
				if dateStr == maxDate {
					latestByFeed[item] = rate
				}
			}
		}

		if len(entries) == 0 || len(seenDays) < 5 {
			continue
		}

		sort.Slice(entries, func(i, j int) bool {
			if entries[i].PriceDate != entries[j].PriceDate {
				return entries[i].PriceDate < entries[j].PriceDate
			}
			return entries[i].ItemName < entries[j].ItemName
		})

		// Verify footer checksums if present.
		var checksums []FeedPriceChecksum
		var warnings []string
		hasFooter := len(sheetSums) > 0 || len(sheetPerBag) > 0 || len(sheetPerKg) > 0
		allOK := true

		seenFeeds := make(map[string]bool)
		var orderedFeeds []string
		for _, fc := range bagCols {
			if !seenFeeds[fc.itemName] && countsByFeed[fc.itemName] > 0 {
				seenFeeds[fc.itemName] = true
				orderedFeeds = append(orderedFeeds, fc.itemName)
			}
		}

		for _, item := range orderedFeeds {
			cnt := countsByFeed[item]
			cSum := math.Round(sumsByFeed[item]*100) / 100
			cBag := math.Round((cSum/float64(cnt))*1000) / 1000
			cKg := math.Round((cBag/75.0)*1000) / 1000

			cs := FeedPriceChecksum{
				ItemName:       item,
				ComputedSum:    cSum,
				ComputedPerBag: cBag,
				ComputedPerKg:  cKg,
				Matched:        true,
			}
			if sSum, ok := sheetSums[item]; ok {
				cs.SheetSum = sSum
				if math.Abs(cSum-sSum) > 0.01 {
					cs.Matched = false
					warnings = append(warnings, fmt.Sprintf("%s sum mismatch: computed %.2f vs sheet %.2f", item, cSum, sSum))
				}
			}
			if sBag, ok := sheetPerBag[item]; ok {
				cs.SheetPerBag = sBag
				if math.Abs(cBag-sBag) > 0.05 {
					cs.Matched = false
					warnings = append(warnings, fmt.Sprintf("%s Per Bag mismatch: computed %.3f vs sheet %.3f", item, cBag, sBag))
				}
			}
			if sKg, ok := sheetPerKg[item]; ok {
				cs.SheetPerKg = sKg
				if math.Abs(cKg-sKg) > 0.05 {
					cs.Matched = false
					warnings = append(warnings, fmt.Sprintf("%s Per Kg mismatch: computed %.3f vs sheet %.3f", item, cKg, sKg))
				}
			}
			if !cs.Matched {
				allOK = false
			}
			checksums = append(checksums, cs)
		}

		if !hasFooter {
			warnings = append(warnings, "No footer checksum rows detected on sheet; please verify daily rates before saving.")
		}

		return &ParsedFeedPriceSheet{
			SheetType:  "MONTHLY_DAILY_GRID",
			Provider:   provider,
			StartDate:  minDate,
			EndDate:    maxDate,
			PriceDate:  maxDate,
			DaysCount:  len(seenDays),
			Entries:    entries,
			FeedPrices: latestByFeed,
			Checksums:  checksums,
			ChecksumOK: allOK,
			Warnings:   warnings,
		}, true
	}

	return nil, false
}

func tryParseWeeklyRateCard(tables [][][]string, lines []string, fallbackYear, fallbackMonth int, fileName string) (*ParsedFeedPriceSheet, bool) {
	provider := detectFeedProvider(lines, tables)
	priceDate := inferSingleDate(tables, lines, fileName, fallbackYear, fallbackMonth)
	if priceDate == "" {
		return nil, false
	}

	feedPrices := make(map[string]float64)

	// 1. Extract from tables first (feed label cell paired with next numeric cell in 500..10000).
	for _, tbl := range tables {
		for _, row := range tbl {
			for cIdx, cell := range row {
				canon := canonicalFeedName(cell)
				if canon == "" {
					continue
				}
				if _, exists := feedPrices[canon]; exists {
					continue
				}
				for nIdx := cIdx + 1; nIdx < len(row); nIdx++ {
					if val, ok := parseFirstNumber(row[nIdx]); ok && val >= 500 && val <= 10000 {
						feedPrices[canon] = math.Round(val*100) / 100
						break
					}
				}
			}
		}
	}

	// 2. Fallback to LINE blocks for any missing feed types (e.g. "Layer Mash 2500 /-").
	for _, line := range lines {
		upper := strings.ToUpper(line)
		if strings.Contains(upper, "NECC") {
			continue
		}
		var canon string
		switch {
		case strings.Contains(upper, "PRE-LAYER") || strings.Contains(upper, "PRE LAYER") || strings.Contains(upper, "PRELAYER"):
			canon = "PRE-LAYER MASH"
		case strings.Contains(upper, "LAYER MASH"):
			canon = "LAYER MASH"
		case strings.Contains(upper, "GROWER MASH"):
			canon = "GROWER MASH"
		case strings.Contains(upper, "CHICK MASH"):
			canon = "CHICK MASH"
		}
		if canon == "" {
			continue
		}
		if _, exists := feedPrices[canon]; exists {
			continue
		}
		matches := reNumber.FindAllString(line, -1)
		for _, m := range matches {
			val, err := strconv.ParseFloat(strings.ReplaceAll(m, ",", ""), 64)
			if err == nil && val >= 500 && val <= 10000 {
				feedPrices[canon] = math.Round(val*100) / 100
				break
			}
		}
	}

	if len(feedPrices) == 0 {
		return nil, false
	}

	order := []string{"LAYER MASH", "PRE-LAYER MASH", "GROWER MASH", "CHICK MASH"}
	var entries []FeedPriceEntry
	for _, item := range order {
		if rate, ok := feedPrices[item]; ok {
			entries = append(entries, FeedPriceEntry{
				PriceDate: priceDate,
				ItemName:  item,
				BagRate:   rate,
			})
		}
	}
	for item, rate := range feedPrices {
		found := false
		for _, o := range order {
			if item == o {
				found = true
				break
			}
		}
		if !found {
			entries = append(entries, FeedPriceEntry{
				PriceDate: priceDate,
				ItemName:  item,
				BagRate:   rate,
			})
		}
	}

	return &ParsedFeedPriceSheet{
		SheetType:  "WEEKLY_CARD",
		Provider:   provider,
		StartDate:  priceDate,
		EndDate:    priceDate,
		PriceDate:  priceDate,
		DaysCount:  1,
		Entries:    entries,
		FeedPrices: feedPrices,
		ChecksumOK: true,
	}, true
}

func inferMonthYearFromText(items []string) (int, int) {
	for _, s := range items {
		m := reMonthYear.FindStringSubmatch(s)
		if len(m) == 3 {
			mNum, ok := feedMonthNameMap[strings.ToUpper(m[1])]
			if !ok {
				continue
			}
			yVal, err := strconv.Atoi(m[2])
			if err != nil {
				continue
			}
			yVal = normalizeYear(yVal)
			if yVal >= 2020 && yVal <= 2035 {
				return yVal, mNum
			}
		}
	}
	return 0, 0
}

func inferSingleDate(tables [][][]string, lines []string, fileName string, fallbackYear, fallbackMonth int) string {
	parseCandidate := func(s string) string {
		if m := reDateDayMonYear.FindStringSubmatch(s); len(m) == 4 {
			d, err1 := strconv.Atoi(m[1])
			mNum, ok := feedMonthNameMap[strings.ToUpper(m[2])]
			y, err2 := strconv.Atoi(m[3])
			if err1 == nil && ok && err2 == nil {
				y = normalizeYear(y)
				if y >= 2020 && y <= 2035 && mNum >= 1 && mNum <= 12 && d >= 1 && d <= 31 {
					ds := fmt.Sprintf("%04d-%02d-%02d", y, mNum, d)
					if _, err := time.Parse("2006-01-02", ds); err == nil {
						return ds
					}
				}
			}
		}
		if m := reDateISO.FindStringSubmatch(s); len(m) == 4 {
			ds := fmt.Sprintf("%s-%02s-%02s", m[1], m[2], m[3])
			if _, err := time.Parse("2006-01-02", ds); err == nil {
				return ds
			}
		}
		if m := reDateNumeric.FindStringSubmatch(s); len(m) == 4 {
			d, err1 := strconv.Atoi(m[1])
			mo, err2 := strconv.Atoi(m[2])
			y, err3 := strconv.Atoi(m[3])
			if err1 == nil && err2 == nil && err3 == nil {
				y = normalizeYear(y)
				if y >= 2020 && y <= 2035 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 {
					ds := fmt.Sprintf("%04d-%02d-%02d", y, mo, d)
					if _, err := time.Parse("2006-01-02", ds); err == nil {
						return ds
					}
				}
			}
		}
		return ""
	}

	// Pass 1: table rows labeled DATE
	for _, tbl := range tables {
		for _, row := range tbl {
			for cIdx, cell := range row {
				if strings.Contains(strings.ToUpper(cell), "DATE") {
					if ds := parseCandidate(cell); ds != "" {
						return ds
					}
					for nIdx := cIdx + 1; nIdx < len(row); nIdx++ {
						if ds := parseCandidate(row[nIdx]); ds != "" {
							return ds
						}
					}
				}
			}
		}
	}

	// Pass 2: lines containing DATE
	for _, line := range lines {
		if strings.Contains(strings.ToUpper(line), "DATE") {
			if ds := parseCandidate(line); ds != "" {
				return ds
			}
		}
	}

	// Pass 3: any line or table cell with a valid date
	for _, line := range lines {
		if ds := parseCandidate(line); ds != "" {
			return ds
		}
	}
	for _, tbl := range tables {
		for _, row := range tbl {
			for _, cell := range row {
				if ds := parseCandidate(cell); ds != "" {
					return ds
				}
			}
		}
	}

	// Pass 4: filename MM_DD_YYYY
	if fileName != "" {
		base := filepath.Base(fileName)
		if m := reFileWeekly.FindStringSubmatch(base); len(m) == 4 {
			mo, err1 := strconv.Atoi(m[1])
			d, err2 := strconv.Atoi(m[2])
			y, err3 := strconv.Atoi(m[3])
			if err1 == nil && err2 == nil && err3 == nil && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 {
				ds := fmt.Sprintf("%04d-%02d-%02d", y, mo, d)
				if _, err := time.Parse("2006-01-02", ds); err == nil {
					return ds
				}
			}
		}
	}

	if fallbackYear >= 2020 && fallbackYear <= 2035 && fallbackMonth >= 1 && fallbackMonth <= 12 {
		return fmt.Sprintf("%04d-%02d-01", fallbackYear, fallbackMonth)
	}
	return ""
}

// UpsertFeedPriceEntries upserts parsed feed price entries into price_history inside a single transaction.
func UpsertFeedPriceEntries(tenantID uuid.UUID, entries []FeedPriceEntry) (int, error) {
	if len(entries) == 0 {
		return 0, nil
	}
	tx, err := database.DB.Begin()
	if err != nil {
		return 0, fmt.Errorf("failed to begin transaction: %w", err)
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback()
		}
	}()

	stmt, err := tx.Prepare(`
		INSERT INTO price_history (tenant_id, price_date, price_type, item_name, price)
		VALUES ($1, $2, 'FEED', $3, $4)
		ON CONFLICT (tenant_id, price_date, price_type, item_name)
		DO UPDATE SET price = EXCLUDED.price
	`)
	if err != nil {
		return 0, fmt.Errorf("failed to prepare upsert statement: %w", err)
	}
	defer stmt.Close()

	count := 0
	for _, e := range entries {
		if e.PriceDate == "" || e.ItemName == "" || e.BagRate <= 0 {
			continue
		}
		if _, err = stmt.Exec(tenantID, e.PriceDate, e.ItemName, e.BagRate); err != nil {
			return 0, fmt.Errorf("failed to upsert %s on %s: %w", e.ItemName, e.PriceDate, err)
		}
		count++
	}

	if err = tx.Commit(); err != nil {
		return 0, fmt.Errorf("failed to commit feed prices: %w", err)
	}
	return count, nil
}

// OverlayPreviewFeedEntries overlays preview (uncommitted) feed price entries onto ledger validation rows
// so the user sees how monthly ledger purchases align before saving to price_history.
func OverlayPreviewFeedEntries(validation *FeedPriceValidationResult, entries []FeedPriceEntry) {
	if validation == nil || len(entries) == 0 {
		return
	}

	byItem := make(map[string][]FeedPriceEntry)
	for _, e := range entries {
		if e.BagRate > 0 && e.PriceDate != "" {
			key := strings.ToUpper(strings.TrimSpace(e.ItemName))
			byItem[key] = append(byItem[key], e)
		}
	}
	for item := range byItem {
		sort.Slice(byItem[item], func(i, j int) bool {
			return byItem[item][i].PriceDate < byItem[item][j].PriceDate
		})
	}

	recounted := FeedPriceValidationSummary{Total: len(validation.Rows)}
	for i := range validation.Rows {
		row := &validation.Rows[i]
		key := strings.ToUpper(strings.TrimSpace(row.ItemName))
		list := byItem[key]
		var best *FeedPriceEntry
		for j := range list {
			if list[j].PriceDate <= row.TransactionDate {
				best = &list[j]
			} else {
				break
			}
		}
		if best != nil && (row.SheetDate == "" || best.PriceDate >= row.SheetDate) {
			sheetPerKg, diffPerKg, diffPct, status := EvaluateFeedPriceAlignment(row.LedgerRatePerKg, best.BagRate)
			row.SheetDate = best.PriceDate
			row.SheetBagRate = best.BagRate
			row.SheetRatePerKg = sheetPerKg
			row.DiffPerKg = diffPerKg
			row.DiffPct = diffPct
			row.Status = status
		}
		switch row.Status {
		case "ALIGNED":
			recounted.Aligned++
		case "MISMATCH":
			recounted.Mismatch++
		default:
			recounted.NoSheetRate++
		}
	}
	validation.Summary = recounted
}
