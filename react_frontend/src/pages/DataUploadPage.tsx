import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { adminAPI, DocumentUploadRecord, ReconciliationReport } from '../services/api';
import { useLanguage } from '../context/LanguageContext';
import { useNavigate } from 'react-router-dom';
import './DataUploadPage.css';

const DataUploadPage: React.FC = () => {
  const { t } = useLanguage();
  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [parsing, setParsing] = useState(false);
  const [asyncStage, setAsyncStage] = useState<string>('');
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState('');
  const [parsedData, setParsedData] = useState<any | null>(null);
  const [currentUploadId, setCurrentUploadId] = useState<number | null>(null);
  const [committedSuccess, setCommittedSuccess] = useState(false);
  const [archivedFeedCard, setArchivedFeedCard] = useState<any | null>(null);
  const [activeTab, setActiveTab] = useState<'feeds' | 'eggs' | 'discounts' | 'payments'>('feeds');
  const [importMode, setImportMode] = useState<'append_file' | 'replace_month'>('append_file');
  const [reconciliation, setReconciliation] = useState<ReconciliationReport | null>(null);
  const [reconcileDecisions, setReconcileDecisions] = useState<Record<number, 'KEEP_LEDGER' | 'KEEP_BOTH'>>({});

  useEffect(() => {
    if (!currentUploadId || !adminAPI?.reconcileUpload) {
      setReconciliation(null);
      return;
    }
    Promise.resolve(adminAPI.reconcileUpload(currentUploadId))
      .then((report) => {
        if (!report || !Array.isArray(report.matches)) {
          setReconciliation(null);
          return;
        }
        setReconciliation(report);
        const initial: Record<number, 'KEEP_LEDGER' | 'KEEP_BOTH'> = {};
        report.matches.forEach((m, idx) => {
          if (m.daily_log_item?.id) {
            initial[idx] = m.status === 'DAILY_LOG_ONLY' ? 'KEEP_BOTH' : 'KEEP_LEDGER';
          }
        });
        setReconcileDecisions(initial);
      })
      .catch(() => setReconciliation(null));
  }, [currentUploadId]);

  // Audit history state
  const [uploadHistory, setUploadHistory] = useState<DocumentUploadRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [yearFilter, setYearFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  const fetchUploadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const records = await adminAPI.listUploads({
        file_type: typeFilter !== 'ALL' ? typeFilter : undefined,
        year: yearFilter !== 'ALL' ? yearFilter : undefined,
      });
      setUploadHistory(records);
    } catch (err) {
      // Non-blocking if table is empty or offline
    } finally {
      setLoadingHistory(false);
    }
  }, [typeFilter, yearFilter]);

  useEffect(() => {
    fetchUploadHistory();
  }, [fetchUploadHistory]);

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFile(e.dataTransfer.files[0]);
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    e.preventDefault();
    if (e.target.files && e.target.files[0]) {
      handleFile(e.target.files[0]);
    }
  };

  const handleFile = (file: File) => {
    const ext = file.name.substring(file.name.lastIndexOf('.')).toLowerCase();
    const allowed = ['.pdf', '.xlsx', '.xls', '.jpg', '.jpeg', '.png', '.webp'];
    if (!allowed.includes(ext)) {
      setError('Please select a valid Ledger PDF (.pdf), Excel (.xlsx, .xls), or Feed Price Card (.jpg, .jpeg, .png)');
      return;
    }
    setSelectedFile(file);
    setError('');
    setParsedData(null);
    setCurrentUploadId(null);
    setCommittedSuccess(false);
    setArchivedFeedCard(null);
  };

  const pollUploadStatus = async (uploadId: number): Promise<DocumentUploadRecord> => {
    for (let attempt = 0; attempt < 45; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const statusRec = await adminAPI.getUploadStatus(uploadId);
      if (statusRec.upload_status === 'PARSED' || statusRec.upload_status === 'COMMITTED' || statusRec.upload_status === 'ARCHIVED') {
        return statusRec;
      }
      if (statusRec.upload_status === 'ERROR') {
        throw new Error(statusRec.error_message || 'Background parser reported an error');
      }
    }
    throw new Error('Statement parsing timed out. Check the S3 Audit Vault below for status updates.');
  };

  const handleParsePreview = async () => {
    if (!selectedFile) return;
    setParsing(true);
    setError('');
    setAsyncStage('Uploading document to AWS S3 Audit Vault...');
    try {
      const initialResp = await adminAPI.uploadLedger(selectedFile, false, { async: true });
      if (initialResp.upload_status === 'ARCHIVED' || initialResp.file_type === 'FEED_PRICE_IMAGE') {
        setArchivedFeedCard(initialResp);
        fetchUploadHistory();
        return;
      }

      if (initialResp.async && initialResp.upload_id) {
        setCurrentUploadId(initialResp.upload_id);
        setAsyncStage('Stored in S3 • Running async ledger extraction & balance check...');
        const completedRec = await pollUploadStatus(initialResp.upload_id);
        const merged = {
          ...(completedRec.parse_result || {}),
          upload_id: completedRec.id,
          s3_bucket: completedRec.s3_bucket,
          s3_key: completedRec.s3_key,
          sha256_hash: completedRec.sha256_hash,
          download_url: completedRec.download_url,
        };
        setParsedData(merged);
      } else {
        setCurrentUploadId(initialResp.upload_id || null);
        setParsedData(initialResp);
      }
      fetchUploadHistory();
    } catch (err: any) {
      setError(err.response?.data?.error || err.message || 'Failed to upload or parse document');
    } finally {
      setParsing(false);
      setAsyncStage('');
    }
  };

  const handleCommitFeedCard = async () => {
    if (!archivedFeedCard?.upload_id && !selectedFile) return;
    setCommitting(true);
    setError('');
    try {
      let committedResp: any;
      if (archivedFeedCard?.upload_id) {
        committedResp = await adminAPI.commitUpload(archivedFeedCard.upload_id);
      } else if (selectedFile) {
        committedResp = await adminAPI.uploadLedger(selectedFile, true);
      }
      setArchivedFeedCard({
        ...archivedFeedCard,
        ...committedResp,
        upload_status: committedResp?.upload_status || 'COMMITTED',
      });
      fetchUploadHistory();
    } catch (err: any) {
      setError(err.response?.data?.error || err.message || 'Failed to save feed prices');
    } finally {
      setCommitting(false);
    }
  };

  const handleCommit = async () => {
    setCommitting(true);
    setError('');
    try {
      if (currentUploadId) {
        const supersedeIds: number[] = [];
        if (reconciliation) {
          reconciliation.matches.forEach((m, idx) => {
            if (m.daily_log_item?.id && reconcileDecisions[idx] === 'KEEP_LEDGER') {
              supersedeIds.push(m.daily_log_item.id);
            }
          });
        }
        if (supersedeIds.length > 0) {
          await adminAPI.commitUpload(currentUploadId, importMode, supersedeIds);
        } else {
          await adminAPI.commitUpload(currentUploadId, importMode);
        }
      } else if (selectedFile) {
        await adminAPI.uploadLedger(selectedFile, true);
      }
      setCommittedSuccess(true);
      fetchUploadHistory();
    } catch (err: any) {
      setError(err.response?.data?.error || err.message || 'Failed to commit ledger to database');
    } finally {
      setCommitting(false);
    }
  };

  const handleReviewHistoricalRecord = (rec: DocumentUploadRecord) => {
    if (!rec.parse_result) return;
    setError('');
    setCommittedSuccess(false);
    if (rec.file_type === 'FEED_PRICE_IMAGE') {
      setParsedData(null);
      setCurrentUploadId(rec.id);
      setArchivedFeedCard({
        ...rec.parse_result,
        upload_id: rec.id,
        file_name: rec.file_name,
        file_type: rec.file_type,
        upload_status: rec.upload_status,
        s3_bucket: rec.s3_bucket,
        s3_key: rec.s3_key,
        sha256_hash: rec.sha256_hash,
        download_url: rec.download_url,
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setArchivedFeedCard(null);
    setCurrentUploadId(rec.id);
    setParsedData({
      ...rec.parse_result,
      upload_id: rec.id,
      s3_bucket: rec.s3_bucket,
      s3_key: rec.s3_key,
      sha256_hash: rec.sha256_hash,
      download_url: rec.download_url,
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleViewUploadFile = async (uploadId?: number, downloadUrl?: string) => {
    setError('');
    if (uploadId && adminAPI?.openUploadFile) {
      try {
        await adminAPI.openUploadFile(uploadId);
        return;
      } catch (err: any) {
        if (downloadUrl) {
          window.open(downloadUrl, '_blank', 'noopener,noreferrer');
          return;
        }
        setError(err?.response?.data?.error || err?.message || 'Failed to open uploaded file');
        return;
      }
    }
    if (downloadUrl) {
      window.open(downloadUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const handleReset = () => {
    setSelectedFile(null);
    setParsedData(null);
    setCurrentUploadId(null);
    setCommittedSuccess(false);
    setArchivedFeedCard(null);
    setError('');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const formatCurrency = (val: number | undefined | null) => {
    if (val === undefined || val === null) return '₹0.00';
    return `₹${val.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  };

  const formatNumber = (val: number | undefined | null) => {
    if (val === undefined || val === null) return '0';
    return val.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  };

  const formatBytes = (bytes?: number) => {
    if (!bytes) return '-';
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    return `${(bytes / 1024).toFixed(1)} KB`;
  };

  const formatPeriod = (year?: number, month?: number) => {
    if (!year) return '-';
    if (!month) return String(year);
    const d = new Date(year, month - 1, 1);
    return `${d.toLocaleString('en-US', { month: 'short' })} ${year}`;
  };

  const summary = parsedData?.summary;

  const filteredUploadHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return uploadHistory;
    return uploadHistory.filter(
      (rec) =>
        rec.file_name.toLowerCase().includes(q) ||
        rec.s3_key.toLowerCase().includes(q) ||
        (rec.upload_source || '').toLowerCase().includes(q)
    );
  }, [uploadHistory, searchQuery]);

  return (
    <div className="data-upload-page">
      <div className="upload-header">
        <div>
          <h2>{t('upload.title')}</h2>
          <span className="upload-subtitle">
            {t('upload.subtitle')}
          </span>
        </div>
      </div>

      {error && <div className="upload-error">{error}</div>}

      {archivedFeedCard && (() => {
        const isMonthlyGrid = archivedFeedCard.sheet_type === 'MONTHLY_DAILY_GRID';
        const entries: Array<{ price_date: string; item_name: string; bag_rate: number }> = Array.isArray(archivedFeedCard.entries)
          ? archivedFeedCard.entries
          : [];
        const dailyRowsByDate: Record<string, Record<string, number>> = {};
        if (isMonthlyGrid && entries.length > 0) {
          entries.forEach((e) => {
            if (!dailyRowsByDate[e.price_date]) dailyRowsByDate[e.price_date] = {};
            dailyRowsByDate[e.price_date][e.item_name] = e.bag_rate;
          });
        }
        const sortedDailyDates = Object.keys(dailyRowsByDate).sort();
        const checksums: Array<any> = Array.isArray(archivedFeedCard.checksums) ? archivedFeedCard.checksums : [];
        const warnings: string[] = Array.isArray(archivedFeedCard.warnings) ? archivedFeedCard.warnings : [];

        return (
          <div className="commit-success-card">
            <div className="success-icon">{archivedFeedCard.upload_status === 'COMMITTED' ? '✅' : '🏷️'}</div>
            <h3>
              {archivedFeedCard.upload_status === 'COMMITTED'
                ? 'Feed Prices Saved & Validated!'
                : archivedFeedCard.feed_prices || entries.length > 0
                  ? 'Feed Price Card Extracted — Ready to Save'
                  : 'Feed Price Sheet Saved!'}
            </h3>
            <p>
              <strong>{archivedFeedCard.file_name}</strong> has been safely backed up to your saved documents.
              {archivedFeedCard.provider && (
                <> Provider: <strong>{archivedFeedCard.provider}</strong>.</>
              )}
              {isMonthlyGrid && archivedFeedCard.start_date && archivedFeedCard.end_date ? (
                <> Range: <strong>{archivedFeedCard.start_date}</strong> to <strong>{archivedFeedCard.end_date}</strong>.</>
              ) : archivedFeedCard.price_date ? (
                <> Effective date: <strong>{archivedFeedCard.price_date}</strong>.</>
              ) : null}
              {archivedFeedCard.upload_status === 'COMMITTED' && typeof archivedFeedCard.inserted === 'number' && archivedFeedCard.inserted > 0 && (
                <> Saved <strong>{archivedFeedCard.inserted}</strong> price history rows.</>
              )}
            </p>

            {(archivedFeedCard.sheet_type || entries.length > 0) && (
              <div style={{ margin: '0.5rem 0 1rem' }}>
                <span className="upload-status-pill status-committed">
                  {isMonthlyGrid
                    ? `Monthly Daily Grid (${archivedFeedCard.days_count || sortedDailyDates.length} days • ${entries.length} rates)`
                    : `Weekly Rate Card (${archivedFeedCard.price_date || '-'})`}
                </span>
              </div>
            )}

            {isMonthlyGrid && (
              <div style={{ margin: '0.75rem 0', textAlign: 'left' }}>
                <div
                  style={{
                    padding: '0.6rem 0.85rem',
                    borderRadius: '8px',
                    marginBottom: '0.75rem',
                    background: archivedFeedCard.checksum_ok ? '#ecfdf5' : '#fef3c7',
                    color: archivedFeedCard.checksum_ok ? '#065f46' : '#92400e',
                    border: `1px solid ${archivedFeedCard.checksum_ok ? '#a7f3d0' : '#fcd34d'}`,
                    fontSize: '0.9rem',
                  }}
                >
                  {archivedFeedCard.checksum_ok
                    ? '✅ All column checksums verified'
                    : '⚠️ Checksum mismatch — review rates before saving'}
                  {warnings.length > 0 && (
                    <ul style={{ margin: '0.35rem 0 0 1.25rem', padding: 0 }}>
                      {warnings.map((w, idx) => (
                        <li key={idx}>{w}</li>
                      ))}
                    </ul>
                  )}
                </div>

                {checksums.length > 0 && (
                  <table className="history-table" style={{ width: '100%', marginBottom: '1rem' }}>
                    <thead>
                      <tr>
                        <th>Feed</th>
                        <th>Sum</th>
                        <th>Per Bag</th>
                        <th>Per Kg</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {checksums.map((cs) => (
                        <tr key={cs.item_name}>
                          <td><strong>{cs.item_name}</strong></td>
                          <td>
                            {Number(cs.computed_sum).toFixed(0)}
                            {cs.sheet_sum ? ` / ${Number(cs.sheet_sum).toFixed(0)}` : ''}
                          </td>
                          <td>
                            ₹{Number(cs.computed_per_bag).toFixed(2)}
                            {cs.sheet_per_bag ? ` / ₹${Number(cs.sheet_per_bag).toFixed(2)}` : ''}
                          </td>
                          <td>
                            ₹{Number(cs.computed_per_kg).toFixed(2)}
                            {cs.sheet_per_kg ? ` / ₹${Number(cs.sheet_per_kg).toFixed(2)}` : ''}
                          </td>
                          <td>
                            <span className={`upload-status-pill status-${cs.matched ? 'committed' : 'error'}`}>
                              {cs.matched ? 'MATCH' : 'MISMATCH'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {sortedDailyDates.length > 0 && (
                  <div style={{ maxHeight: '260px', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px', marginBottom: '1rem' }}>
                    <table className="history-table" style={{ width: '100%', marginBottom: 0 }}>
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>LM</th>
                          <th>PLM</th>
                          <th>GM</th>
                          <th>CM</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sortedDailyDates.map((dt) => (
                          <tr key={dt}>
                            <td>{dt}</td>
                            <td>{dailyRowsByDate[dt]['LAYER MASH'] ? `₹${dailyRowsByDate[dt]['LAYER MASH'].toFixed(0)}` : '-'}</td>
                            <td>{dailyRowsByDate[dt]['PRE-LAYER MASH'] ? `₹${dailyRowsByDate[dt]['PRE-LAYER MASH'].toFixed(0)}` : '-'}</td>
                            <td>{dailyRowsByDate[dt]['GROWER MASH'] ? `₹${dailyRowsByDate[dt]['GROWER MASH'].toFixed(0)}` : '-'}</td>
                            <td>{dailyRowsByDate[dt]['CHICK MASH'] ? `₹${dailyRowsByDate[dt]['CHICK MASH'].toFixed(0)}` : '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {!isMonthlyGrid && archivedFeedCard.feed_prices && (
              <div style={{ margin: '1rem 0', textAlign: 'left' }}>
                <table className="history-table" style={{ width: '100%', marginBottom: '1rem' }}>
                  <thead>
                    <tr>
                      <th>Feed Type</th>
                      <th>Sheet Rate (per 75kg bag)</th>
                      <th>Equivalent (₹/kg)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(archivedFeedCard.feed_prices).map(([item, bagRate]: [string, any]) => (
                      <tr key={item}>
                        <td><strong>{item}</strong></td>
                        <td>₹{Number(bagRate).toFixed(2)}</td>
                        <td>₹{(Number(bagRate) / 75).toFixed(2)}/kg</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {archivedFeedCard.validation && (
              <div style={{ margin: '1rem 0', textAlign: 'left' }}>
                <h4 style={{ marginBottom: '0.5rem' }}>
                  Monthly Ledger Alignment ({archivedFeedCard.validation.summary?.aligned || 0} aligned,{' '}
                  {archivedFeedCard.validation.summary?.mismatch || 0} mismatch,{' '}
                  {archivedFeedCard.validation.summary?.no_sheet_rate || 0} missing sheet rate)
                </h4>
                {archivedFeedCard.validation.rows?.length > 0 ? (
                  <table className="history-table" style={{ width: '100%', marginBottom: '1rem' }}>
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Feed</th>
                        <th>Ledger ₹/kg</th>
                        <th>Sheet ₹/kg</th>
                        <th>Diff</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {archivedFeedCard.validation.rows.map((row: any) => (
                        <tr key={row.transaction_id}>
                          <td>{row.transaction_date}</td>
                          <td>{row.item_name}</td>
                          <td>₹{Number(row.ledger_rate_per_kg).toFixed(2)}</td>
                          <td>{row.sheet_rate_per_kg ? `₹${Number(row.sheet_rate_per_kg).toFixed(2)}` : '-'}</td>
                          <td>{row.diff_per_kg !== undefined && row.sheet_rate_per_kg ? `₹${Number(row.diff_per_kg).toFixed(2)}` : '-'}</td>
                          <td>
                            <span className={`upload-status-pill status-${row.status === 'ALIGNED' ? 'committed' : row.status === 'MISMATCH' ? 'error' : 'archived'}`}>
                              {row.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p style={{ color: '#64748b', fontSize: '0.9rem' }}>
                    No ledger FEED purchases found in this month to compare against.
                  </p>
                )}
              </div>
            )}

            {archivedFeedCard.ocr_warning && (
              <p style={{ color: '#64748b', fontSize: '0.85rem', marginBottom: '0.75rem' }}>
                Note: {archivedFeedCard.ocr_warning}
              </p>
            )}

            <div className="success-actions">
              {archivedFeedCard.upload_status === 'PREVIEWED' && (archivedFeedCard.upload_id || selectedFile) && (
                <button
                  className="view-btn"
                  onClick={handleCommitFeedCard}
                  disabled={committing}
                >
                  {committing ? 'Saving...' : 'Confirm & Save to Price History'}
                </button>
              )}
              {(archivedFeedCard.upload_id || archivedFeedCard.download_url) && (
                <button
                  type="button"
                  className="view-btn"
                  onClick={() => handleViewUploadFile(archivedFeedCard.upload_id, archivedFeedCard.download_url)}
                >
                  View Uploaded File
                </button>
              )}
              <button className="another-btn" onClick={handleReset}>
                Upload Another Document
              </button>
            </div>
          </div>
        );
      })()}

      {committedSuccess && (
        <div className="commit-success-card">
          <div className="success-icon">✅</div>
          <h3>Statement Checked & Saved!</h3>
          <p>
            {parsedData?.pdf_filename || selectedFile?.name} for <strong>{summary?.ledger_period || `${parsedData?.month}/${parsedData?.year}`}</strong> has been backed up and saved to your farm records.
          </p>
          <div className="success-actions">
            <button
              className="view-btn"
              onClick={() => navigate('/')}
            >
              View Month in Dashboard
            </button>
            <button
              className="another-btn"
              onClick={handleReset}
            >
              Upload Another Statement
            </button>
          </div>
        </div>
      )}

      {!committedSuccess && !archivedFeedCard && !parsedData && (
        <div className="upload-box-wrapper">
          <form
            className={`upload-dropzone ${dragActive ? 'drag-active' : ''}`}
            onDragEnter={handleDrag}
            onDragLeave={handleDrag}
            onDragOver={handleDrag}
            onDrop={handleDrop}
            onSubmit={(e) => e.preventDefault()}
          >
            <input
              ref={fileInputRef}
              type="file"
              id="file-upload-input"
              accept=".pdf,.xlsx,.xls,.jpg,.jpeg,.png,.webp"
              onChange={handleChange}
              style={{ display: 'none' }}
            />
            <div className="dropzone-content">
              <span className="drop-icon">☁️</span>
              <h3>{t('upload.dropTitle')}</h3>
              <p>{t('upload.dropHint')}</p>
              <button
                type="button"
                className="select-file-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                {t('upload.browseFile')}
              </button>
            </div>
          </form>

          {selectedFile && (
            <div className="selected-file-panel">
              <div className="file-info">
                <span className="file-name">{selectedFile.name}</span>
                <span className="file-size">({formatBytes(selectedFile.size)})</span>
              </div>
              <div className="file-actions">
                <button
                  type="button"
                  className="cancel-btn"
                  onClick={handleReset}
                  disabled={parsing}
                >
                  {t('upload.clear')}
                </button>
                <button
                  type="button"
                  className="parse-btn"
                  onClick={handleParsePreview}
                  disabled={parsing}
                >
                  {parsing ? (asyncStage || t('upload.checking')) : t('upload.submitBtn')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Pre-Commit Review & Verification View */}
      {!committedSuccess && !archivedFeedCard && parsedData && summary && (
        <div className="parsed-review-card">
          <div className="review-header">
            <div>
              <h3>Statement Validation Preview</h3>
              <span className="review-meta">
                Provider: <strong>{summary.feed_provider || 'Feed Provider'}</strong> | Period: <strong>{summary.ledger_period || `${parsedData.month}/${parsedData.year}`}</strong>
              </span>
            </div>
            <div className="validation-pill-box">
              {parsedData.download_url && (
                <a
                  href={parsedData.download_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="s3-link-pill"
                >
                  ⬇ Original File
                </a>
              )}
              {summary.validation_difference === 0 || summary.validation_difference < 1 ? (
                <span className="badge-pass">✓ Statement Math Balanced</span>
              ) : (
                <span className="badge-warn">Diff: {formatCurrency(summary.validation_difference)}</span>
              )}
            </div>
          </div>

          {/* Quick Metrics Bar */}
          <div className="review-metrics-grid">
            <div className="review-metric">
              <span className="r-label">Total Egg Revenue</span>
              <span className="r-val">{formatCurrency(summary.total_eggs)}</span>
            </div>
            <div className="review-metric">
              <span className="r-label">Total Feed Invoiced</span>
              <span className="r-val">{formatCurrency(summary.total_feeds)}</span>
            </div>
            <div className="review-metric">
              <span className="r-label">Medicines & Supplements</span>
              <span className="r-val">{formatCurrency(summary.total_medicines)}</span>
            </div>
            <div className="review-metric">
              <span className="r-label">Discounts / Credit Notes</span>
              <span className="r-val positive">+{formatCurrency(summary.total_discounts)}</span>
            </div>
            <div className="review-metric highlight">
              <span className="r-label">Statement Net Profit</span>
              <span className="r-val">{formatCurrency(summary.net_profit)}</span>
            </div>
            <div className="review-metric">
              <span className="r-label">Payments Received</span>
              <span className="r-val">{formatCurrency(summary.total_payments)}</span>
            </div>
          </div>

          {/* Balance Check */}
          <div className="balance-check-banner">
            <span>Opening Balance: <strong>{formatCurrency(summary.opening_balance)}</strong></span>
            <span>+ Net Statement: <strong>{formatCurrency(summary.net_profit)}</strong></span>
            <span>- Payments: <strong>{formatCurrency(summary.total_payments)}</strong></span>
            <span>= Closing Balance: <strong>{formatCurrency(summary.closing_balance)}</strong></span>
          </div>

          {/* Tabbed Line Items Table */}
          <div className="line-items-section">
            <div className="tab-buttons">
              <button
                className={activeTab === 'feeds' ? 'active' : ''}
                onClick={() => setActiveTab('feeds')}
              >
                Feeds ({parsedData.feeds?.length || 0})
              </button>
              <button
                className={activeTab === 'eggs' ? 'active' : ''}
                onClick={() => setActiveTab('eggs')}
              >
                Eggs ({parsedData.eggs?.length || 0})
              </button>
              <button
                className={activeTab === 'discounts' ? 'active' : ''}
                onClick={() => setActiveTab('discounts')}
              >
                Discounts & Credit Notes ({parsedData.discounts?.length || 0})
              </button>
              <button
                className={activeTab === 'payments' ? 'active' : ''}
                onClick={() => setActiveTab('payments')}
              >
                Payments ({parsedData.payments?.length || 0})
              </button>
            </div>

            <div className="table-wrapper">
              {activeTab === 'feeds' && (
                <table className="review-table">
                  <thead>
                    <tr>
                      <th>Feed Item</th>
                      <th>Quantity</th>
                      <th>Unit</th>
                      <th>Total Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedData.feeds?.map((item: any, i: number) => (
                      <tr key={i}>
                        <td className="item-name-cell">
                          {item.item_name}
                          {item.item_name.toUpperCase().includes('GM') || item.item_name.toUpperCase().includes('GROWER') ? (
                            <span className="tag-grower">Grower</span>
                          ) : item.item_name.toUpperCase().includes('CRUMBLE') || item.item_name.toUpperCase().includes('CHICK') ? (
                            <span className="tag-chick">Chick</span>
                          ) : (
                            <span className="tag-layer">Layer</span>
                          )}
                        </td>
                        <td>{formatNumber(item.total_qty)}</td>
                        <td>{item.unit || 'KGS'}</td>
                        <td className="amount-cell">{formatCurrency(item.total_amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {activeTab === 'eggs' && (
                <table className="review-table">
                  <thead>
                    <tr>
                      <th>Egg Type</th>
                      <th>Quantity (Nos)</th>
                      <th>Total Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedData.eggs?.map((item: any, i: number) => (
                      <tr key={i}>
                        <td>{item.item_name}</td>
                        <td>{formatNumber(item.total_qty)} Nos</td>
                        <td className="amount-cell">{formatCurrency(item.total_amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {activeTab === 'discounts' && (
                <table className="review-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Description</th>
                      <th>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedData.discounts?.map((item: any, i: number) => (
                      <tr key={i}>
                        <td>{item.date || '-'}</td>
                        <td>{item.raw || 'Credit Note'}</td>
                        <td className="amount-cell positive">+{formatCurrency(item.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {activeTab === 'payments' && (
                <table className="review-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Description</th>
                      <th>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedData.payments?.map((item: any, i: number) => (
                      <tr key={i}>
                        <td>{item.date || '-'}</td>
                        <td>{item.raw || 'Payment'}</td>
                        <td className="amount-cell">{formatCurrency(item.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* Action Footer */}
          <div className="import-mode-box">
            <div className="import-mode-title">How should this statement be saved for this month?</div>
            <label className="import-mode-option">
              <input
                type="radio"
                name="importMode"
                value="append_file"
                checked={importMode === 'append_file'}
                onChange={() => setImportMode('append_file')}
              />
              <div>
                <strong>Add / Keep other files for this month</strong>
                <span>Use for partial-month statements (e.g., Everest 1st–15th + Sakthi 16th–31st). Re-uploading the same filename still replaces that file&apos;s entries.</span>
              </div>
            </label>
            <label className="import-mode-option">
              <input
                type="radio"
                name="importMode"
                value="replace_month"
                checked={importMode === 'replace_month'}
                onChange={() => setImportMode('replace_month')}
              />
              <div>
                <strong>Replace all ledger imports for this month</strong>
                <span>Use when uploading a revised full-month statement under a new filename. Clears earlier ledger imports for this month while keeping manual entries.</span>
              </div>
            </label>
          </div>

          {reconciliation &&
            (reconciliation.summary.exact_match > 0 ||
              reconciliation.summary.date_shift > 0 ||
              reconciliation.summary.mismatch > 0 ||
              reconciliation.summary.daily_log_only > 0) && (
              <div style={{ margin: '1.25rem 0', padding: '1rem', borderRadius: '10px', border: '1px solid #cbd5e1', background: '#f8fafc' }}>
                <h4 style={{ marginTop: 0, marginBottom: '0.5rem' }}>
                  Daily Log vs Ledger Reconciliation
                </h4>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem', fontSize: '0.82rem' }}>
                  <span style={{ background: '#dcfce7', color: '#166534', padding: '0.2rem 0.55rem', borderRadius: '999px', fontWeight: 600 }}>
                    Exact Match: {reconciliation.summary.exact_match}
                  </span>
                  <span style={{ background: '#fef9c3', color: '#854d0e', padding: '0.2rem 0.55rem', borderRadius: '999px', fontWeight: 600 }}>
                    Date Shift (±1–2d): {reconciliation.summary.date_shift}
                  </span>
                  <span style={{ background: '#fee2e2', color: '#991b1b', padding: '0.2rem 0.55rem', borderRadius: '999px', fontWeight: 600 }}>
                    Mismatch / Unmatched: {reconciliation.summary.mismatch + reconciliation.summary.daily_log_only}
                  </span>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table className="review-table" style={{ width: '100%' }}>
                    <thead>
                      <tr>
                        <th>Match</th>
                        <th>Ledger Entry</th>
                        <th>Daily Log Entry</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reconciliation.matches
                        .filter((m) => m.status !== 'LEDGER_ONLY')
                        .map((m, idx) => {
                          const bg =
                            m.color === 'green' ? '#f0fdf4' : m.color === 'yellow' ? '#fefce8' : '#fef2f2';
                          const badgeBg =
                            m.color === 'green' ? '#dcfce7' : m.color === 'yellow' ? '#fef9c3' : '#fee2e2';
                          const badgeColor =
                            m.color === 'green' ? '#166534' : m.color === 'yellow' ? '#854d0e' : '#991b1b';
                          return (
                            <tr key={idx} style={{ background: bg }}>
                              <td>
                                <span style={{ background: badgeBg, color: badgeColor, padding: '0.2rem 0.5rem', borderRadius: '999px', fontSize: '0.76rem', fontWeight: 700 }}>
                                  {m.status === 'DATE_SHIFT'
                                    ? `DATE SHIFT (${m.date_diff_days && m.date_diff_days > 0 ? '+' : ''}${m.date_diff_days}d)`
                                    : m.status.replace('_', ' ')}
                                </span>
                              </td>
                              <td>
                                {m.ledger_item
                                  ? `${m.ledger_item.date} · ${m.ledger_item.item_name} (${m.ledger_item.quantity || '-'} / ₹${m.ledger_item.amount.toLocaleString('en-IN')})`
                                  : '—'}
                              </td>
                              <td>
                                {m.daily_log_item
                                  ? `${m.daily_log_item.date} · ${m.daily_log_item.item_name} (${m.daily_log_item.quantity || '-'} / ₹${m.daily_log_item.amount.toLocaleString('en-IN')})`
                                  : '—'}
                              </td>
                              <td>
                                {m.daily_log_item?.id ? (
                                  <select
                                    aria-label={`Resolution for reconciliation row ${idx}`}
                                    value={reconcileDecisions[idx] || 'KEEP_LEDGER'}
                                    onChange={(e) =>
                                      setReconcileDecisions((prev) => ({
                                        ...prev,
                                        [idx]: e.target.value as 'KEEP_LEDGER' | 'KEEP_BOTH',
                                      }))
                                    }
                                    style={{ fontSize: '0.8rem', padding: '0.25rem 0.45rem', borderRadius: '6px' }}
                                  >
                                    <option value="KEEP_LEDGER">Use Ledger (replace daily log)</option>
                                    <option value="KEEP_BOTH">Keep Both</option>
                                  </select>
                                ) : (
                                  <span>—</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

          <div className="review-actions-bar">
            <button
              type="button"
              className="back-btn"
              onClick={handleReset}
              disabled={committing}
            >
              Cancel / Back to Upload
            </button>
            <button
              type="button"
              className="confirm-commit-btn"
              onClick={handleCommit}
              disabled={committing}
            >
              {committing ? 'Committing to Database...' : '✓ Approve & Save to Farm Records'}
            </button>
          </div>
        </div>
      )}

      {/* S3 Document Audit Vault & Upload History */}
      <div className="audit-vault-section">
        <div className="audit-vault-header">
          <div>
            <h3>{t('upload.vaultTitle')}</h3>
            <span className="audit-vault-subtitle">
              {t('upload.vaultSubtitle')}
            </span>
          </div>
          <div className="audit-vault-filters">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('upload.searchPlaceholder')}
              className="vault-search-input"
            />
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="vault-filter-select"
            >
              <option value="ALL">{t('upload.allTypes')}</option>
              <option value="LEDGER_PDF">{t('upload.ledgerPdfs')}</option>
              <option value="FEED_PRICE_IMAGE">{t('upload.feedPriceHistory')}</option>
              <option value="PARSED_EXCEL">{t('upload.parsedExcels')}</option>
            </select>
            <select
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              className="vault-filter-select"
            >
              <option value="ALL">{t('upload.allYears')}</option>
              <option value="2026">2026</option>
              <option value="2025">2025</option>
              <option value="2024">2024</option>
            </select>
            <button
              type="button"
              className="vault-refresh-btn"
              onClick={fetchUploadHistory}
              disabled={loadingHistory}
            >
              {loadingHistory ? t('upload.refreshing') : t('upload.refreshBtn')}
            </button>
          </div>
        </div>

        <div className="table-wrapper">
          <table className="review-table audit-vault-table">
            <thead>
              <tr>
                <th>{t('upload.colDocument')}</th>
                <th>{t('upload.colType')}</th>
                <th>{t('upload.colPeriod')}</th>
                <th>{t('upload.colSize')}</th>
                <th>{t('upload.colStatus')}</th>
                <th>{t('upload.colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {filteredUploadHistory.length === 0 ? (
                <tr>
                  <td colSpan={6} className="empty-vault-cell">
                    {loadingHistory ? t('upload.loadingDocs') : t('upload.noDocs')}
                  </td>
                </tr>
              ) : (
                filteredUploadHistory.map((rec) => (
                  <tr key={rec.id}>
                    <td className="item-name-cell">
                      <strong>{rec.file_name}</strong>
                      <div className="vault-source-meta">
                        {new Date(rec.created_at).toLocaleDateString('en-IN')}
                      </div>
                    </td>
                    <td>
                      <span className={`doc-type-badge type-${rec.file_type.toLowerCase()}`}>
                        {rec.file_type === 'LEDGER_PDF'
                          ? '📄 Ledger PDF'
                          : rec.file_type === 'FEED_PRICE_IMAGE'
                          ? '🏷️ Feed Price Card'
                          : '📊 Parsed Excel'}
                      </span>
                    </td>
                    <td>{formatPeriod(rec.document_year, rec.document_month)}</td>
                    <td>
                      <div>{formatBytes(rec.file_size)}</div>
                    </td>
                    <td>
                      <span className={`upload-status-pill status-${rec.upload_status.toLowerCase()}`}>
                        {rec.upload_status}
                      </span>
                    </td>
                    <td className="vault-actions-cell">
                      {rec.parse_result && (
                        <button
                          type="button"
                          className="vault-action-btn review"
                          onClick={() => handleReviewHistoricalRecord(rec)}
                        >
                          {t('upload.reviewBtn')}
                        </button>
                      )}
                      {(rec.id || rec.download_url) && (
                        <button
                          type="button"
                          className="vault-action-btn download"
                          onClick={() => handleViewUploadFile(rec.id, rec.download_url)}
                        >
                          {t('upload.viewFileBtn')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default DataUploadPage;
