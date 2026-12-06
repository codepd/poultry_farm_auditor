package handlers

import (
	"database/sql"
	"math"
	"net/http"
	"poultry-farm-api/config"
	"strings"
	"testing"
)

func TestClassifyFeedStage(t *testing.T) {
	tests := []struct {
		itemName  string
		wantStage string
	}{
		{"LAYER MASH", "LAYER"},
		{"SYLO - LM", "LAYER"},
		{"SYLO L M", "LAYER"},
		{"LAYER CHICKS CRUMBLE 50KG", "CHICK"},
		{"LCC 1", "CHICK"},
		{"SYLO - C M", "CHICK"},
		{"CHICK MASH", "CHICK"},
		{"SYLO- G M", "GROWER"},
		{"GROWER MASH", "GROWER"},
		{"SYLO - PLM", "PRELAYER"},
		{"PRE-LAYER MASH", "PRELAYER"},
		{"SHELL GRIT", "OTHER"},
	}

	for _, tc := range tests {
		gotStage, _ := classifyFeedStage(tc.itemName)
		if gotStage != tc.wantStage {
			t.Errorf("classifyFeedStage(%q) = %q, want %q", tc.itemName, gotStage, tc.wantStage)
		}
	}
}

func TestAnalyticsCacheLifecycleAndInvalidation(t *testing.T) {
	InvalidateAnalyticsCache("")

	tenantA := "8d7939f7-b716-4eb0-98d4-544c18c8dfb8"
	tenantB := "11111111-2222-3333-4444-555555555555"

	keyA1 := tenantA + ":enhanced:2026:9:true"
	keyA2 := tenantA + ":last12m:true"
	keyB1 := tenantB + ":enhanced:2026:9:true"

	setAnalyticsCached(keyA1, map[string]interface{}{"month": 9})
	setAnalyticsCached(keyA2, map[string]interface{}{"months": 12})
	setAnalyticsCached(keyB1, map[string]interface{}{"month": 9})

	if _, ok := getAnalyticsCached(keyA1); !ok {
		t.Fatalf("expected keyA1 to be cached")
	}
	if _, ok := getAnalyticsCached(keyA2); !ok {
		t.Fatalf("expected keyA2 to be cached")
	}
	if _, ok := getAnalyticsCached(keyB1); !ok {
		t.Fatalf("expected keyB1 to be cached")
	}

	// Invalidate tenantA only
	InvalidateAnalyticsCache(tenantA)

	if _, ok := getAnalyticsCached(keyA1); ok {
		t.Errorf("expected keyA1 to be evicted after tenantA invalidation")
	}
	if _, ok := getAnalyticsCached(keyA2); ok {
		t.Errorf("expected keyA2 to be evicted after tenantA invalidation")
	}
	if _, ok := getAnalyticsCached(keyB1); !ok {
		t.Errorf("expected keyB1 to remain cached after tenantA invalidation")
	}
}

func TestSanitizeFloat(t *testing.T) {
	if got := sanitizeFloat(math.NaN()); got != 0 {
		t.Errorf("sanitizeFloat(NaN) = %v, want 0", got)
	}
	if got := sanitizeFloat(math.Inf(1)); got != 0 {
		t.Errorf("sanitizeFloat(+Inf) = %v, want 0", got)
	}
	if got := sanitizeFloat(math.Inf(-1)); got != 0 {
		t.Errorf("sanitizeFloat(-Inf) = %v, want 0", got)
	}
	if got := sanitizeFloat(123.45); got != 123.45 {
		t.Errorf("sanitizeFloat(123.45) = %v, want 123.45", got)
	}
}

func TestSeptember2026ProfitAndPerEggConsistency(t *testing.T) {
	// Real September 2026 numbers from Pradeep Farm snapshot:
	// Eggs Sold: 7,98,060 Nos
	// Egg Revenue: ₹43,31,665.32
	// Discounts: ₹38,557.00
	// Layer Feed: ₹32,99,736.22
	// Rearing Feed: ₹6,45,796.36
	// Total Feed: ₹39,45,532.58
	// Medicines: ₹96,115.00
	// Overheads: ₹3,82,000.00
	eggsSold := 798060.0
	eggRev := 4331665.32
	discounts := 38557.0
	layerFeed := 3299736.22
	rearingFeed := 645796.36
	totalFeed := layerFeed + rearingFeed
	meds := 96115.0
	overheads := 382000.0

	// 1. Flock Operating Profit (Eggs + Discounts - Layer Feed - Meds)
	flockProfit := (eggRev + discounts) - (layerFeed + meds)
	flockProfitPerEgg := flockProfit / eggsSold
	if math.Abs(flockProfit-974371.10) > 0.01 {
		t.Errorf("flockOperatingProfit = %.2f, want 974371.10", flockProfit)
	}
	if math.Abs(flockProfitPerEgg-1.2209) > 0.01 {
		t.Errorf("flockProfitPerEgg = %.4f, want ~1.22", flockProfitPerEgg)
	}

	// 2. Statement Ledger Profit (Eggs + Discounts - Total Feed - Meds)
	ledgerProfit := (eggRev + discounts) - (totalFeed + meds)
	ledgerProfitPerEgg := ledgerProfit / eggsSold
	if math.Abs(ledgerProfit-328574.74) > 0.01 {
		t.Errorf("ledgerNetProfit = %.2f, want 328574.74", ledgerProfit)
	}
	if math.Abs(ledgerProfitPerEgg-0.4117) > 0.01 {
		t.Errorf("ledgerProfitPerEgg = %.4f, want ~0.41", ledgerProfitPerEgg)
	}

	// 3. Comprehensive Farm Net Profit (Eggs + Discounts - Total Feed - Meds - Overheads)
	farmProfit := (eggRev + discounts) - (totalFeed + meds + overheads)
	farmProfitPerEgg := farmProfit / eggsSold
	if math.Abs(farmProfit-(-53425.26)) > 0.01 {
		t.Errorf("farmNetProfit = %.2f, want -53425.26", farmProfit)
	}
	if math.Abs(farmProfitPerEgg-(-0.0669)) > 0.01 {
		t.Errorf("farmProfitPerEgg = %.4f, want ~-0.07", farmProfitPerEgg)
	}
}

func TestOTPVaultEncryptionAndHashing(t *testing.T) {
	cfg := &config.Config{
		OTPEncryptionKey: "unit-test-kms-vault-master-key-2026",
	}

	rawOTP := "482910"
	phone := "+919876543210"

	encrypted, keySource, err := EncryptOTP(rawOTP, cfg)
	if err != nil {
		t.Fatalf("EncryptOTP failed: %v", err)
	}
	if !strings.HasPrefix(encrypted, "enc:v1:") {
		t.Errorf("expected encrypted OTP to start with enc:v1:, got %s", encrypted)
	}
	if strings.Contains(encrypted, rawOTP) {
		t.Errorf("encrypted OTP %q must never contain raw OTP %q", encrypted, rawOTP)
	}
	if keySource != "ENV:OTP_ENCRYPTION_KEY" {
		t.Errorf("expected keySource ENV:OTP_ENCRYPTION_KEY, got %s", keySource)
	}

	// Verify round-trip decryption with Vault key
	decrypted, err := DecryptOTP(encrypted, cfg)
	if err != nil {
		t.Fatalf("DecryptOTP failed: %v", err)
	}
	if decrypted != rawOTP {
		t.Errorf("DecryptOTP = %q, want %q", decrypted, rawOTP)
	}

	// Verify decryption fails with wrong key
	wrongCfg := &config.Config{OTPEncryptionKey: "wrong-key"}
	if _, err := DecryptOTP(encrypted, wrongCfg); err == nil {
		t.Errorf("expected DecryptOTP with wrong key to fail, but succeeded")
	}

	// Verify deterministic HMAC-SHA256 lookup hash
	hash1 := HashOTPForLookup(phone, rawOTP, cfg)
	hash2 := HashOTPForLookup(phone, rawOTP, cfg)
	if hash1 != hash2 {
		t.Errorf("expected deterministic HMAC hash, got %s vs %s", hash1, hash2)
	}
	if !strings.HasPrefix(hash1, "hmac:v1:") || strings.Contains(hash1, rawOTP) {
		t.Errorf("invalid OTP HMAC hash: %s", hash1)
	}

	// Verify HMAC-signed WhatsApp Magic Token authenticity & recipient binding
	signedTok, err := GenerateSignedMagicToken(phone, cfg)
	if err != nil {
		t.Fatalf("GenerateSignedMagicToken failed: %v", err)
	}
	if !VerifySignedMagicToken(signedTok, phone, cfg) {
		t.Errorf("VerifySignedMagicToken failed for valid token and matching phone")
	}
	if VerifySignedMagicToken(signedTok, "+919999999999", cfg) {
		t.Errorf("VerifySignedMagicToken must reject token when used with a different phone number")
	}
	if VerifySignedMagicToken(signedTok+"tampered", phone, cfg) {
		t.Errorf("VerifySignedMagicToken must reject tampered signature")
	}
	if !phonesMatch("+919876543210", "9876543210") || phonesMatch("+919876543210", "+919111111111") {
		t.Errorf("phonesMatch failed phone number verification check")
	}
}

func TestResolveLayingAgeWeeks(t *testing.T) {
	if got := resolveLayingAgeWeeks(sql.NullInt64{Int64: 18, Valid: true}); got != 18 {
		t.Errorf("expected 18, got %d", got)
	}
	if got := resolveLayingAgeWeeks(sql.NullInt64{Int64: 22, Valid: true}); got != 22 {
		t.Errorf("expected 22, got %d", got)
	}
	if got := resolveLayingAgeWeeks(sql.NullInt64{Valid: false}); got != 22 {
		t.Errorf("expected default 22, got %d", got)
	}
	if got := resolveLayingAgeWeeks(sql.NullInt64{Int64: 5, Valid: true}); got != 22 {
		t.Errorf("expected fallback 22 for out-of-range value, got %d", got)
	}
}

func TestIsValidAssignableRole(t *testing.T) {
	for _, r := range []string{"CO_OWNER", "ADMIN", "MANAGER", "AUDITOR", "OTHER_USER", "manager"} {
		if !isValidAssignableRole(r) {
			t.Errorf("expected role %q to be assignable", r)
		}
	}
	for _, r := range []string{"OWNER", "SUPERADMIN", ""} {
		if isValidAssignableRole(r) {
			t.Errorf("expected role %q NOT to be assignable", r)
		}
	}
}

func TestNormalizeFeedItemName(t *testing.T) {
	cases := map[string]string{
		"LM":             "LAYER MASH",
		"SYLO -L M":      "LAYER MASH",
		"Layer Mash":     "LAYER MASH",
		"PLM":            "PRE-LAYER MASH",
		"SYLO - PLM":     "PRE-LAYER MASH",
		"Pre Layer Mash": "PRE-LAYER MASH",
		"GM":             "GROWER MASH",
		"SYLO - G M":     "GROWER MASH",
		"CM":             "CHICK MASH",
		"SYLO - C M":     "CHICK MASH",
		"Custom Feed":    "CUSTOM FEED",
	}
	for input, expected := range cases {
		if got := normalizeFeedItemName(input); got != expected {
			t.Errorf("normalizeFeedItemName(%q) = %q, want %q", input, got, expected)
		}
	}
}

func TestEvaluateFeedPriceAlignment(t *testing.T) {
	// 2250 / 75 = 30.00/kg -> ledger 30.20/kg is within 0.50/kg => ALIGNED
	sheetPerKg, diffPerKg, _, status := EvaluateFeedPriceAlignment(30.20, 2250)
	if sheetPerKg != 30.00 || diffPerKg != 0.20 || status != "ALIGNED" {
		t.Errorf("expected ALIGNED (30.00, 0.20), got (%v, %v, %s)", sheetPerKg, diffPerKg, status)
	}

	// 2250 / 75 = 30.00/kg -> ledger 34.00/kg is > 0.50/kg and > 2% => MISMATCH
	_, diff2, _, status2 := EvaluateFeedPriceAlignment(34.00, 2250)
	if diff2 != 4.00 || status2 != "MISMATCH" {
		t.Errorf("expected MISMATCH (diff=4.00), got (%v, %s)", diff2, status2)
	}

	// Missing sheet rate => NO_SHEET_RATE
	_, _, _, status3 := EvaluateFeedPriceAlignment(30.00, 0)
	if status3 != "NO_SHEET_RATE" {
		t.Errorf("expected NO_SHEET_RATE, got %s", status3)
	}
}

func TestResolveStepDownRole(t *testing.T) {
	if got := resolveStepDownRole(""); got != "CO_OWNER" {
		t.Errorf("expected default CO_OWNER, got %q", got)
	}
	if got := resolveStepDownRole("admin"); got != "ADMIN" {
		t.Errorf("expected ADMIN, got %q", got)
	}
	if got := resolveStepDownRole("OWNER"); got != "CO_OWNER" {
		t.Errorf("expected invalid OWNER step-down to fall back to CO_OWNER, got %q", got)
	}
}

func TestDailyLogApprovalHelpers(t *testing.T) {
	for _, r := range []string{"OWNER", "CO_OWNER", "ADMIN", "MANAGER"} {
		if !CanApproveDailyLogs(r) {
			t.Errorf("expected %s to approve daily logs", r)
		}
		if got := ResolveInitialDailyLogStatus(r); got != "APPROVED" {
			t.Errorf("expected %s submission to auto-approve, got %s", r, got)
		}
	}
	for _, r := range []string{"OTHER_USER", "AUDITOR", ""} {
		if CanApproveDailyLogs(r) {
			t.Errorf("expected %s NOT to approve daily logs", r)
		}
		if got := ResolveInitialDailyLogStatus(r); got != "PENDING_APPROVAL" {
			t.Errorf("expected %s submission to be PENDING_APPROVAL, got %s", r, got)
		}
	}
}

func TestReconcileLedgerVsDailyLogs(t *testing.T) {
	ledger := []ReconcileItem{
		{Date: "2026-11-10", Category: "EGG", ItemName: "LARGE EGG", Quantity: 500, Amount: 2750},
		{Date: "2026-11-18", Category: "EGG", ItemName: "LARGE EGG", Quantity: 1000, Amount: 5500},
		{Date: "2026-11-20", Category: "FEED", ItemName: "LAYER MASH", Quantity: 750, Amount: 22500},
		{Date: "2026-11-25", Category: "OTHER", ItemName: "Discount", Amount: 500},
	}
	daily := []ReconcileItem{
		{ID: 1, Date: "2026-11-10", Category: "EGG", ItemName: "LARGE EGG", Quantity: 500, Amount: 2750, Source: "DAILY_LOG"},
		{ID: 2, Date: "2026-11-17", Category: "EGG", ItemName: "LARGE EGG", Quantity: 1000, Amount: 5500, Source: "DAILY_LOG"},
		{ID: 3, Date: "2026-11-20", Category: "FEED", ItemName: "LAYER MASH", Quantity: 600, Amount: 18000, Source: "DAILY_LOG"},
		{ID: 4, Date: "2026-11-22", Category: "MEDICINE", ItemName: "D3 FORTE", Amount: 1200, Source: "DAILY_LOG"},
	}

	report := ReconcileLedgerVsDailyLogs(ledger, daily)
	if report.Summary.ExactMatch != 1 {
		t.Errorf("expected 1 exact match, got %d", report.Summary.ExactMatch)
	}
	if report.Summary.DateShift != 1 {
		t.Errorf("expected 1 date shift (Nov 17 vs Nov 18), got %d", report.Summary.DateShift)
	}
	if report.Summary.Mismatch != 1 {
		t.Errorf("expected 1 mismatch, got %d", report.Summary.Mismatch)
	}
	if report.Summary.LedgerOnly != 1 || report.Summary.DailyLogOnly != 1 {
		t.Errorf("expected 1 ledger_only and 1 daily_log_only, got %+v", report.Summary)
	}
}

func TestResolveFrontendURL(t *testing.T) {
	t.Setenv("FRONTEND_URL", "")
	req, _ := http.NewRequest("POST", "https://api-dev.mykolipannai.com/api/users/invite", nil)
	req.Header.Set("Origin", "https://mykolipannai.com")
	if got := resolveFrontendURL(req); got != "https://mykolipannai.com" {
		t.Errorf("expected Origin https://mykolipannai.com, got %q", got)
	}

	reqNoOrigin, _ := http.NewRequest("POST", "https://api-dev.mykolipannai.com/api/users/invite", nil)
	reqNoOrigin.Header.Set("Referer", "https://app-dev.mykolipannai.com/team")
	if got := resolveFrontendURL(reqNoOrigin); got != "https://app-dev.mykolipannai.com" {
		t.Errorf("expected Referer origin https://app-dev.mykolipannai.com, got %q", got)
	}
}

func TestComputeAgeBracketAndBatchYields(t *testing.T) {
	batches := []BatchAgeSnapshot{
		{BatchID: 1, BatchName: "Pullet Batch", AgeWeeks: 20, HenCount: 1000},
		{BatchID: 2, BatchName: "Ramp Batch", AgeWeeks: 25, HenCount: 1000},
		{BatchID: 3, BatchName: "Peak Batch", AgeWeeks: 35, HenCount: 2000},
	}
	eggQty := map[string]float64{
		"SMALL EGG":  15000, // 15000 / (1000 * 30) = 50%
		"MEDIUM EGG": 24000, // 24000 / (1000 * 30) = 80%
		"LARGE EGG":  54000, // 54000 / (2000 * 30) = 90%
	}
	brackets, batchYields := ComputeAgeBracketAndBatchYields(batches, eggQty, 30)
	if len(brackets) != 3 {
		t.Fatalf("expected 3 age brackets, got %d", len(brackets))
	}
	if brackets[0].YieldPct != 50.0 || brackets[1].YieldPct != 80.0 || brackets[2].YieldPct != 90.0 {
		t.Errorf("unexpected bracket yields: %+v", brackets)
	}
	if len(batchYields) != 3 || batchYields[0].MatchedEggType != "PULLET / SMALL" || batchYields[2].MatchedEggType != "LARGE EGG" {
		t.Errorf("unexpected batch yields: %+v", batchYields)
	}
}

func TestComputeAgeBracketAndBatchYields_OrphanSmallEggsTo22_28w(t *testing.T) {
	batches := []BatchAgeSnapshot{
		{BatchID: 1, BatchName: "Apr 2026", AgeWeeks: 24, HenCount: 11000},
		{BatchID: 2, BatchName: "Jan 2026", AgeWeeks: 40, HenCount: 30918},
	}
	eggQty := map[string]float64{
		"SMALL EGG": 43400,  // 43400 / (11000 * 30) = 13.15%
		"LARGE EGG": 925700, // 925700 / (30918 * 30) = 99.80%
	}
	brackets, batchYields := ComputeAgeBracketAndBatchYields(batches, eggQty, 30)
	if brackets[1].Bracket != "22_28w" || brackets[1].YieldPct <= 0 || brackets[1].MatchedEggType != "PULLET / SMALL" {
		t.Fatalf("expected 22_28w to absorb SMALL EGG when 18_22w has 0 hens, got %+v", brackets[1])
	}
	if len(batchYields) != 2 || batchYields[0].MatchedEggType != "PULLET / SMALL" || batchYields[0].EstimatedYield <= 0 {
		t.Fatalf("expected batch 24w to inherit PULLET / SMALL yield, got %+v", batchYields)
	}
}

func TestComputeAgeBracketAndBatchYields_ProportionalWhenActiveBracketUnmatched(t *testing.T) {
	batches := []BatchAgeSnapshot{
		{BatchID: 1, BatchName: "Early", AgeWeeks: 20, HenCount: 1000},
		{BatchID: 2, BatchName: "Ramp", AgeWeeks: 24, HenCount: 1000},
		{BatchID: 3, BatchName: "Peak", AgeWeeks: 40, HenCount: 2000},
	}
	eggQty := map[string]float64{
		"SMALL EGG": 12000,
		"LARGE EGG": 60000, // total 72000 across 4000 hens * 30d = 60%
	}
	brackets, _ := ComputeAgeBracketAndBatchYields(batches, eggQty, 30)
	for _, b := range brackets {
		if b.YieldPct != 60.0 || b.MatchedEggType != "" {
			t.Fatalf("expected proportional 60%% fallback when active 22_28w has no medium eggs, got %+v", b)
		}
	}
}
