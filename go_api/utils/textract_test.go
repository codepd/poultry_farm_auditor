package utils

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTextractAnalyzeDocument(t *testing.T) {
	rawDoc := []byte("fake-image-bytes")
	expectedB64 := base64.StdEncoding.EncodeToString(rawDoc)

	var gotTarget, gotAuth, gotToken, gotContentType string
	var gotBody struct {
		Document struct {
			Bytes string `json:"Bytes"`
		} `json:"Document"`
		FeatureTypes []string `json:"FeatureTypes"`
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotTarget = r.Header.Get("X-Amz-Target")
		gotAuth = r.Header.Get("Authorization")
		gotToken = r.Header.Get("X-Amz-Security-Token")
		gotContentType = r.Header.Get("Content-Type")
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &gotBody)

		w.Header().Set("Content-Type", "application/x-amz-json-1.1")
		_, _ = w.Write([]byte(`{"Blocks":[{"Id":"l1","BlockType":"LINE","Text":"Nov -26"}]}`))
	}))
	defer srv.Close()

	oldOverride := textractEndpointOverride
	textractEndpointOverride = srv.URL + "/"
	t.Cleanup(func() { textractEndpointOverride = oldOverride })

	t.Setenv("AWS_ACCESS_KEY_ID", "ASIATESTKEY")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "testsecretkey")
	t.Setenv("AWS_SESSION_TOKEN", "testsess")

	resp, err := TextractAnalyzeDocument("ap-south-1", "", rawDoc)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if gotTarget != "Textract.AnalyzeDocument" {
		t.Fatalf("expected X-Amz-Target Textract.AnalyzeDocument, got %q", gotTarget)
	}
	if gotContentType != "application/x-amz-json-1.1" {
		t.Fatalf("unexpected Content-Type: %q", gotContentType)
	}
	if gotToken != "testsess" {
		t.Fatalf("expected X-Amz-Security-Token testsess, got %q", gotToken)
	}
	if !strings.HasPrefix(gotAuth, "AWS4-HMAC-SHA256 ") || !strings.Contains(gotAuth, "/textract/aws4_request") {
		t.Fatalf("unexpected Authorization header: %q", gotAuth)
	}
	if gotBody.Document.Bytes != expectedB64 {
		t.Fatalf("expected base64 document bytes %q, got %q", expectedB64, gotBody.Document.Bytes)
	}
	if len(gotBody.FeatureTypes) != 1 || gotBody.FeatureTypes[0] != "TABLES" {
		t.Fatalf("expected FeatureTypes [TABLES], got %v", gotBody.FeatureTypes)
	}
	if len(resp.Blocks) != 1 || resp.Blocks[0].Text != "Nov -26" {
		t.Fatalf("unexpected response blocks: %+v", resp.Blocks)
	}
}

func TestExtractTextractTablesAndLines(t *testing.T) {
	resp := &TextractAnalyzeResponse{
		Blocks: []TextractBlock{
			{Id: "l1", BlockType: "LINE", Text: "SAKTHI Poultry Feeds"},
			{
				Id:        "t1",
				BlockType: "TABLE",
				Relationships: []TextractRelationship{
					{Type: "CHILD", Ids: []string{"c11", "c12", "c21", "c22"}},
				},
			},
			{
				Id: "c11", BlockType: "CELL", RowIndex: 1, ColumnIndex: 1,
				Relationships: []TextractRelationship{{Type: "CHILD", Ids: []string{"w1", "w2"}}},
			},
			{
				Id: "c12", BlockType: "CELL", RowIndex: 1, ColumnIndex: 2,
				Relationships: []TextractRelationship{{Type: "CHILD", Ids: []string{"w3"}}},
			},
			{
				Id: "c21", BlockType: "CELL", RowIndex: 2, ColumnIndex: 1,
				Relationships: []TextractRelationship{{Type: "CHILD", Ids: []string{"w4", "w5"}}},
			},
			{
				Id: "c22", BlockType: "CELL", RowIndex: 2, ColumnIndex: 2,
				Relationships: []TextractRelationship{{Type: "CHILD", Ids: []string{"w6"}}},
			},
			{Id: "w1", BlockType: "WORD", Text: "Feed"},
			{Id: "w2", BlockType: "WORD", Text: "Type"},
			{Id: "w3", BlockType: "WORD", Text: "Rate"},
			{Id: "w4", BlockType: "WORD", Text: "Layer"},
			{Id: "w5", BlockType: "WORD", Text: "Mash"},
			{Id: "w6", BlockType: "WORD", Text: "2500"},
			{Id: "l2", BlockType: "LINE", Text: "DATE 01/Jun/26"},
		},
	}

	tables, lines := ExtractTextractTablesAndLines(resp)
	if len(lines) != 2 || lines[0] != "SAKTHI Poultry Feeds" || lines[1] != "DATE 01/Jun/26" {
		t.Fatalf("unexpected lines: %v", lines)
	}
	if len(tables) != 1 || len(tables[0]) != 2 || len(tables[0][0]) != 2 {
		t.Fatalf("unexpected tables shape: %+v", tables)
	}
	if tables[0][0][0] != "Feed Type" || tables[0][0][1] != "Rate" || tables[0][1][0] != "Layer Mash" || tables[0][1][1] != "2500" {
		t.Fatalf("unexpected table contents: %+v", tables[0])
	}
}
