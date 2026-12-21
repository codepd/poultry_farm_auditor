package utils

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// textractEndpointOverride allows unit tests to redirect Textract requests to httptest.Server.
var textractEndpointOverride string

// TextractRelationship references child blocks in a Textract AnalyzeDocument response.
type TextractRelationship struct {
	Type string   `json:"Type"`
	Ids  []string `json:"Ids"`
}

// TextractBlock represents a single block returned by AWS Textract AnalyzeDocument.
type TextractBlock struct {
	Id            string                 `json:"Id"`
	BlockType     string                 `json:"BlockType"`
	Text          string                 `json:"Text"`
	RowIndex      int                    `json:"RowIndex"`
	ColumnIndex   int                    `json:"ColumnIndex"`
	Relationships []TextractRelationship `json:"Relationships"`
}

// TextractAnalyzeResponse is the subset of the Textract AnalyzeDocument JSON response we consume.
type TextractAnalyzeResponse struct {
	Blocks []TextractBlock `json:"Blocks"`
}

// TextractAnalyzeDocument calls AWS Textract AnalyzeDocument with FeatureTypes=["TABLES"]
// using SigV4 and the shared credential resolver (EKS Pod Identity, IMDSv2, env, or AWS SSO CLI).
func TextractAnalyzeDocument(region, profile string, docBytes []byte) (*TextractAnalyzeResponse, error) {
	if len(docBytes) == 0 {
		return nil, fmt.Errorf("empty document bytes passed to Textract")
	}
	creds, err := ResolveAWSCredentials(profile)
	if err != nil {
		return nil, err
	}
	if region == "" {
		region = "ap-south-1"
	}

	endpoint := fmt.Sprintf("https://textract.%s.amazonaws.com/", region)
	host := fmt.Sprintf("textract.%s.amazonaws.com", region)
	canonicalURI := "/"
	if textractEndpointOverride != "" {
		endpoint = textractEndpointOverride
		if parsed, parseErr := url.Parse(endpoint); parseErr == nil {
			host = parsed.Host
			if parsed.Path != "" {
				canonicalURI = parsed.Path
			}
		}
	}

	payloadStruct := struct {
		Document struct {
			Bytes string `json:"Bytes"`
		} `json:"Document"`
		FeatureTypes []string `json:"FeatureTypes"`
	}{
		FeatureTypes: []string{"TABLES"},
	}
	payloadStruct.Document.Bytes = base64.StdEncoding.EncodeToString(docBytes)

	payload, err := json.Marshal(payloadStruct)
	if err != nil {
		return nil, fmt.Errorf("failed to marshal Textract request: %w", err)
	}

	req, err := http.NewRequest("POST", endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}

	payloadHash := sha256Hex(payload)
	now := time.Now().UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")

	req.Host = host
	req.Header.Set("Host", host)
	req.Header.Set("Content-Type", "application/x-amz-json-1.1")
	req.Header.Set("X-Amz-Target", "Textract.AnalyzeDocument")
	req.Header.Set("X-Amz-Date", amzDate)
	if creds.SessionToken != "" {
		req.Header.Set("X-Amz-Security-Token", creds.SessionToken)
	}

	signAWSRequest(req, creds, region, "textract", canonicalURI, payloadHash, amzDate, dateStamp)

	client := &http.Client{Timeout: 30 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("Textract request failed: %w", err)
	}
	defer resp.Body.Close()

	bodyBytes, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read Textract response: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("Textract AnalyzeDocument failed (%d): %s", resp.StatusCode, strings.TrimSpace(string(bodyBytes)))
	}

	var parsed TextractAnalyzeResponse
	if err := json.Unmarshal(bodyBytes, &parsed); err != nil {
		return nil, fmt.Errorf("failed to decode Textract response: %w", err)
	}
	return &parsed, nil
}

// ExtractTextractTablesAndLines reconstructs dense 2D string matrices for every TABLE block
// and collects LINE block texts in document order.
func ExtractTextractTablesAndLines(resp *TextractAnalyzeResponse) ([][][]string, []string) {
	if resp == nil || len(resp.Blocks) == 0 {
		return nil, nil
	}

	blockByID := make(map[string]TextractBlock, len(resp.Blocks))
	for _, b := range resp.Blocks {
		blockByID[b.Id] = b
	}

	var lines []string
	var tables [][][]string

	for _, b := range resp.Blocks {
		if b.BlockType == "LINE" && strings.TrimSpace(b.Text) != "" {
			lines = append(lines, strings.TrimSpace(b.Text))
			continue
		}
		if b.BlockType != "TABLE" {
			continue
		}

		var cells []TextractBlock
		maxRow, maxCol := 0, 0
		for _, rel := range b.Relationships {
			if rel.Type != "CHILD" {
				continue
			}
			for _, id := range rel.Ids {
				cell, ok := blockByID[id]
				if !ok || cell.BlockType != "CELL" {
					continue
				}
				cells = append(cells, cell)
				if cell.RowIndex > maxRow {
					maxRow = cell.RowIndex
				}
				if cell.ColumnIndex > maxCol {
					maxCol = cell.ColumnIndex
				}
			}
		}
		if maxRow == 0 || maxCol == 0 {
			continue
		}

		grid := make([][]string, maxRow)
		for r := range grid {
			grid[r] = make([]string, maxCol)
		}

		for _, cell := range cells {
			if cell.RowIndex < 1 || cell.ColumnIndex < 1 {
				continue
			}
			var words []string
			for _, rel := range cell.Relationships {
				if rel.Type != "CHILD" {
					continue
				}
				for _, wid := range rel.Ids {
					wb, ok := blockByID[wid]
					if !ok {
						continue
					}
					if wb.BlockType == "WORD" && strings.TrimSpace(wb.Text) != "" {
						words = append(words, strings.TrimSpace(wb.Text))
					}
				}
			}
			grid[cell.RowIndex-1][cell.ColumnIndex-1] = strings.Join(words, " ")
		}

		tables = append(tables, grid)
	}

	return tables, lines
}
