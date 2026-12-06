import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import api, { FeedPriceValidationResult, FeedPriceValidationRow, tenantsAPI } from '../services/api';
import PriceLineChart from '../components/PriceHistory/PriceLineChart';
import { parseDateValue } from '../utils/dateUtils';
import './PriceHistoryPage.css';

const FEED_BAG_WEIGHT_KG = 75;
type FeedDisplayUnit = 'PER_BAG' | 'PER_KG';

const toDisplayFeedPrice = (bagPrice: number, unit: FeedDisplayUnit): number =>
  unit === 'PER_KG' ? Math.round((bagPrice / FEED_BAG_WEIGHT_KG) * 100) / 100 : bagPrice;

const toCanonicalBagPrice = (inputPrice: number, unit: FeedDisplayUnit): number =>
  unit === 'PER_KG' ? Math.round(inputPrice * FEED_BAG_WEIGHT_KG * 100) / 100 : inputPrice;

interface PriceHistory {
  id: number;
  tenant_id: string;
  price_date: string;
  price_type: string;
  item_name: string;
  price: number;
  created_at: string;
}

type ViewMode = 'chart' | 'table';

const PriceHistoryPage: React.FC = () => {
  const { currentTenant } = useAuth();
  const { t, tItem } = useLanguage();
  const [prices, setPrices] = useState<PriceHistory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('chart');
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingPrice, setEditingPrice] = useState<PriceHistory | null>(null);
  const [formData, setFormData] = useState({
    price_date: new Date().toISOString().split('T')[0],
    price_type: 'EGG',
    item_name: '',
    price: 0,
  });
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [yearOnYearMode, setYearOnYearMode] = useState(false);
  const [selectedYears, setSelectedYears] = useState<number[]>([]);
  const [selectedEggItem, setSelectedEggItem] = useState<string>('');
  const [selectedFeedItem, setSelectedFeedItem] = useState<string>('');
  const [feedValidation, setFeedValidation] = useState<FeedPriceValidationResult | null>(null);
  const [feedDisplayUnit, setFeedDisplayUnit] = useState<FeedDisplayUnit>(
    (currentTenant as any)?.feed_price_display_unit === 'PER_KG' ? 'PER_KG' : 'PER_BAG'
  );
  const [savingFeedUnit, setSavingFeedUnit] = useState(false);

  // Check if user can edit (OWNER, CO_OWNER, ADMIN, or MANAGER role)
  const canEdit = Boolean(currentTenant && ['OWNER', 'CO_OWNER', 'ADMIN', 'MANAGER'].includes(currentTenant.role));
  const canManageTenantUnit = Boolean(currentTenant && ['OWNER', 'CO_OWNER', 'ADMIN'].includes(currentTenant.role));

  // Get available years from prices
  const availableYears = React.useMemo(() => {
    const years = Array.from(
      new Set(prices.map(p => parseDateValue(p.price_date).getFullYear()))
    ).sort((a, b) => b - a); // Most recent first
    return years;
  }, [prices]);

  // Set default year to current year or most recent available year
  React.useEffect(() => {
    if (availableYears.length > 0 && selectedYear === null) {
      const currentYear = new Date().getFullYear();
      setSelectedYear(availableYears.includes(currentYear) ? currentYear : availableYears[0]);
    }
  }, [availableYears, selectedYear]);

  // Initialize year-on-year selection with last 2 years
  React.useEffect(() => {
    if (yearOnYearMode && availableYears.length >= 2 && selectedYears.length === 0) {
      setSelectedYears([availableYears[0], availableYears[1]]);
    } else if (!yearOnYearMode) {
      setSelectedYears([]);
    }
  }, [yearOnYearMode, availableYears, selectedYears.length]);

  useEffect(() => {
    fetchPrices();
  }, []);

  useEffect(() => {
    const tenantId = currentTenant?.tenant_id;
    if (!tenantId || !tenantsAPI?.getTenant) return;
    let active = true;
    Promise.resolve(tenantsAPI.getTenant(tenantId))
      .then((res) => {
        if (!active) return;
        const unit = res?.feed_price_display_unit ?? (res as any)?.data?.feed_price_display_unit;
        if (unit === 'PER_KG' || unit === 'PER_BAG') {
          setFeedDisplayUnit(unit);
        }
      })
      .catch(() => {
        // Non-blocking fallback to currentTenant/default
      });
    return () => {
      active = false;
    };
  }, [currentTenant?.tenant_id]);

  const handleFeedDisplayUnitChange = async (nextUnit: FeedDisplayUnit) => {
    const tenantId = currentTenant?.tenant_id;
    if (!tenantId || nextUnit === feedDisplayUnit) return;
    const prev = feedDisplayUnit;
    setFeedDisplayUnit(nextUnit);
    try {
      setSavingFeedUnit(true);
      await tenantsAPI.updateTenant(tenantId, { feed_price_display_unit: nextUnit });
    } catch (err: any) {
      setFeedDisplayUnit(prev);
      setError(err?.response?.data?.error || 'Failed to update feed price display unit');
    } finally {
      setSavingFeedUnit(false);
    }
  };

  const fetchPrices = async () => {
    try {
      setLoading(true);
      setError('');
      const [eggRes, feedRes] = await Promise.all([
        api.get<{ success: boolean; data: PriceHistory[] | null }>('/prices?price_type=EGG'),
        api.get<{ success: boolean; data: PriceHistory[] | null }>('/prices?price_type=FEED'),
      ]);
      const eggData = Array.isArray(eggRes.data.data) ? eggRes.data.data : [];
      const feedData = Array.isArray(feedRes.data.data) ? feedRes.data.data : [];
      setPrices([...eggData, ...feedData]);
      try {
        const valRes = await api.get<{ success: boolean; data: FeedPriceValidationResult }>('/prices/feed-validation');
        if (valRes?.data?.data && Array.isArray(valRes.data.data.rows)) {
          setFeedValidation(valRes.data.data);
        }
      } catch {
        // Non-blocking: feed validation is optional if ledger data is absent
      }
    } catch (err: any) {
      setError('Failed to load price history');
      console.error(err);
      setPrices([]);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        ...formData,
        price:
          formData.price_type === 'FEED'
            ? toCanonicalBagPrice(formData.price, feedDisplayUnit)
            : formData.price,
      };
      if (editingPrice) {
        await api.put(`/prices/${editingPrice.id}`, payload);
      } else {
        await api.post('/prices', payload);
      }
      setShowAddForm(false);
      setEditingPrice(null);
      setFormData({
        price_date: new Date().toISOString().split('T')[0],
        price_type: 'EGG',
        item_name: '',
        price: 0,
      });
      fetchPrices();
    } catch (err: any) {
      setError(err.response?.data?.error || `Failed to ${editingPrice ? 'update' : 'create'} price entry`);
    }
  };

  const handleEdit = (price: PriceHistory) => {
    setEditingPrice(price);
    setFormData({
      price_date: price.price_date,
      price_type: price.price_type,
      item_name: price.item_name,
      price:
        price.price_type === 'FEED'
          ? toDisplayFeedPrice(price.price, feedDisplayUnit)
          : price.price,
    });
    setShowAddForm(true);
  };

  const handleAddFromValidationRow = (row: FeedPriceValidationRow) => {
    setEditingPrice(null);
    setFormData({
      price_date: row.transaction_date,
      price_type: 'FEED',
      item_name: row.item_name,
      price:
        feedDisplayUnit === 'PER_KG'
          ? row.ledger_rate_per_kg
          : Math.round(row.ledger_rate_per_kg * FEED_BAG_WEIGHT_KG * 100) / 100,
    });
    setShowAddForm(true);
  };

  const handleEditFromValidationRow = (row: FeedPriceValidationRow) => {
    if (!row.sheet_price_id) return;
    const existing = prices.find((p) => p.id === row.sheet_price_id);
    if (existing) {
      handleEdit(existing);
      return;
    }
    handleEdit({
      id: row.sheet_price_id,
      tenant_id: currentTenant?.tenant_id || '',
      price_date: row.sheet_date || row.transaction_date,
      price_type: 'FEED',
      item_name: row.item_name,
      price: row.sheet_bag_rate || 0,
      created_at: '',
    });
  };

  const handleDelete = async (id: number) => {
    if (!window.confirm('Are you sure you want to delete this price entry?')) {
      return;
    }
    try {
      await api.delete(`/prices/${id}`);
      fetchPrices();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Failed to delete price entry');
    }
  };

  const handleChartPointClick = (price: PriceHistory) => {
    if (canEdit && price.id !== 0) {
      // Look up canonical price record in case chart displayed converted per-kg feed price
      const canonical = prices.find((p) => p.id === price.id) || price;
      handleEdit(canonical);
    }
  };

  const formatPriceDate = (price: PriceHistory) => {
    if (price.id === 0 && price.price_date.endsWith('-01')) {
      return parseDateValue(price.price_date).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    }
    return parseDateValue(price.price_date).toLocaleDateString();
  };

  const formatCreatedAt = (price: PriceHistory) => (
    price.id === 0 ? 'Monthly Average' : new Date(price.created_at).toLocaleString()
  );

  // Group prices by type and item
  const groupedPrices = (prices || []).reduce((acc, price) => {
    if (!price) return acc;
    const key = `${price.price_type}-${price.item_name}`;
    if (!acc[key]) {
      acc[key] = [];
    }
    acc[key].push(price);
    return acc;
  }, {} as Record<string, PriceHistory[]>);

  // Get unique item names for filtering
  const eggItemNames = React.useMemo(() => {
    const items = Array.from(new Set(prices.filter(p => p.price_type === 'EGG').map(p => p.item_name)))
      .sort((a, b) => {
        const order = ['LARGE EGG', 'MEDIUM EGG', 'SMALL EGG'];
        const aIndex = order.findIndex(o => a.includes(o));
        const bIndex = order.findIndex(o => b.includes(o));
        if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex;
        if (aIndex !== -1) return -1;
        if (bIndex !== -1) return 1;
        return a.localeCompare(b);
      });
    return items;
  }, [prices]);

  const feedItemNames = React.useMemo(() => {
    const items = Array.from(new Set(prices.filter(p => p.price_type === 'FEED').map(p => p.item_name)))
      .sort((a, b) => {
        // Prioritize common feed types
        const order = ['LAYER MASH', 'PRE-LAYER MASH', 'PRE LAYER MASH', 'PLM', 'GROWER MASH', 'CHICK MASH'];
        const aIndex = order.findIndex(o => a.toUpperCase().includes(o.toUpperCase()));
        const bIndex = order.findIndex(o => b.toUpperCase().includes(o.toUpperCase()));
        if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex;
        if (aIndex !== -1) return -1;
        if (bIndex !== -1) return 1;
        return a.localeCompare(b);
      });
    return items;
  }, [prices]);

  // Default each chart to a single primary line (LARGE EGG / LAYER MASH) for readability
  React.useEffect(() => {
    if (!selectedEggItem && eggItemNames.length > 0) {
      const defaultEgg = eggItemNames.find((item) => item.toUpperCase() === 'LARGE EGG') || eggItemNames[0];
      setSelectedEggItem(defaultEgg);
    }
  }, [eggItemNames, selectedEggItem]);

  React.useEffect(() => {
    if (!selectedFeedItem && feedItemNames.length > 0) {
      const defaultFeed = feedItemNames.find((item) => item.toUpperCase() === 'LAYER MASH') || feedItemNames[0];
      setSelectedFeedItem(defaultFeed);
    }
  }, [feedItemNames, selectedFeedItem]);

  // Separate Egg and Feed prices, filtered by per-chart dropdown (1 line by default, or ALL)
  const eggPrices = prices.filter(p =>
    p.price_type === 'EGG' &&
    (!selectedEggItem || selectedEggItem === 'ALL' || p.item_name === selectedEggItem)
  );
  const feedPrices = prices.filter(p =>
    p.price_type === 'FEED' &&
    (!selectedFeedItem || selectedFeedItem === 'ALL' || p.item_name === selectedFeedItem)
  );
  const displayFeedPrices = React.useMemo(
    () =>
      feedPrices.map((p) => ({
        ...p,
        price: toDisplayFeedPrice(p.price, feedDisplayUnit),
      })),
    [feedPrices, feedDisplayUnit]
  );

  return (
    <div className="price-history-page">
      <div className="page-header">
        <h1>{t('prices.title')}</h1>
        <div className="header-actions">
          <div className="view-toggle">
            <button
              className={viewMode === 'chart' ? 'active' : ''}
              onClick={() => setViewMode('chart')}
            >
              {t('prices.chartView')}
            </button>
            <button
              className={viewMode === 'table' ? 'active' : ''}
              onClick={() => setViewMode('table')}
            >
              {t('prices.tableView')}
            </button>
          </div>
          {canEdit && (
            <button onClick={() => {
              setShowAddForm(!showAddForm);
              setEditingPrice(null);
              setFormData({
                price_date: new Date().toISOString().split('T')[0],
                price_type: 'EGG',
                item_name: '',
                price: 0,
              });
            }} className="add-btn">
              {showAddForm ? t('header.cancel') : t('prices.addPrice')}
            </button>
          )}
        </div>
      </div>

      {showAddForm && (
        <div className="add-price-form">
          <h2>{editingPrice ? 'Edit Price' : 'Add New Price'}</h2>
          <form onSubmit={handleSubmit}>
            <div className="form-row">
              <div className="form-group">
                <label>Date</label>
                <input
                  type="date"
                  value={formData.price_date}
                  onChange={(e) => setFormData({ ...formData, price_date: e.target.value })}
                  title="Price date"
                  aria-label="Price date"
                  required
                />
              </div>
              <div className="form-group">
                <label>Type</label>
                <select
                  value={formData.price_type}
                  onChange={(e) => setFormData({ ...formData, price_type: e.target.value })}
                  title="Price type"
                  aria-label="Price type"
                  required
                >
                  <option value="EGG">Egg</option>
                  <option value="FEED">Feed</option>
                </select>
              </div>
              <div className="form-group">
                <label>Item Name</label>
                <input
                  type="text"
                  value={formData.item_name}
                  onChange={(e) => setFormData({ ...formData, item_name: e.target.value })}
                  placeholder="e.g., LARGE EGG, LAYER MASH"
                  required
                />
              </div>
              <div className="form-group">
                <label>
                  {formData.price_type === 'FEED'
                    ? feedDisplayUnit === 'PER_KG'
                      ? 'Price (₹ / kg)'
                      : `Price (₹ / ${FEED_BAG_WEIGHT_KG}kg bag)`
                    : 'Price (₹)'}
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={formData.price || ''}
                  onChange={(e) => setFormData({ ...formData, price: parseFloat(e.target.value) || 0 })}
                  title="Price amount"
                  aria-label="Price amount"
                  required
                />
                {formData.price_type === 'FEED' && formData.price > 0 && (
                  <small style={{ color: '#475569', marginTop: '0.25rem', display: 'block' }}>
                    {feedDisplayUnit === 'PER_KG'
                      ? `${FEED_BAG_WEIGHT_KG}kg bag rate: ₹${(formData.price * FEED_BAG_WEIGHT_KG).toFixed(2)}`
                      : `Per kg rate: ₹${(formData.price / FEED_BAG_WEIGHT_KG).toFixed(2)}/kg`}
                  </small>
                )}
              </div>
            </div>
            <div className="form-actions">
              <button type="submit" className="submit-btn">
                {editingPrice ? 'Update Price' : 'Add Price'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddForm(false);
                  setEditingPrice(null);
                }}
                className="cancel-btn"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {error && <div className="error-message">{error}</div>}

      {loading ? (
        <div className="loading">Loading price history...</div>
      ) : prices.length === 0 ? (
        <div className="no-data">No price history found</div>
      ) : viewMode === 'chart' ? (
        <>
          {/* Year Selection Controls */}
          <div className="year-controls">
            <div className="year-control-group">
              <label>
                <input
                  type="checkbox"
                  checked={yearOnYearMode}
                  onChange={(e) => setYearOnYearMode(e.target.checked)}
                />
                <span>Year-on-Year Comparison</span>
              </label>
            </div>
            {yearOnYearMode ? (
              <>
                <div className="year-control-group">
                  <label>Select Years to Compare:</label>
                  <div className="year-checkboxes">
                    {availableYears.map(year => (
                      <label key={year} className="year-checkbox">
                        <input
                          type="checkbox"
                          checked={selectedYears.includes(year)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedYears([...selectedYears, year].sort((a, b) => b - a));
                            } else {
                              setSelectedYears(selectedYears.filter(y => y !== year));
                            }
                          }}
                        />
                        <span>{year}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="year-control-group">
                  <label>Select Year:</label>
                  <select
                    value={selectedYear || ''}
                    onChange={(e) => setSelectedYear(parseInt(e.target.value))}
                    className="year-select"
                    title="Select year"
                    aria-label="Select year"
                  >
                    <option value="">All Years</option>
                    {availableYears.map(year => (
                      <option key={year} value={year}>{year}</option>
                    ))}
                  </select>
                </div>
              </>
            )}
          </div>

          <div className="chart-panes">
            <div className="chart-pane">
              <div className="pane-header pane-header-row">
                <div>
                  <h2>{t('prices.eggPrices')}</h2>
                  <p className="pane-subtitle">
                    {yearOnYearMode 
                      ? `Year-on-year comparison: ${selectedYears.join(' vs ')}`
                      : selectedYear 
                        ? `Price trends for ${selectedYear}`
                        : selectedEggItem === 'ALL'
                          ? 'Price trends over time for all egg types'
                          : `Price trend for ${selectedEggItem || 'egg'}`
                    }
                  </p>
                </div>
                {eggItemNames.length > 0 && (
                  <div className="pane-filter-control">
                    <label htmlFor="egg-item-select">Egg Type:</label>
                    <select
                      id="egg-item-select"
                      aria-label="Select Egg Type"
                      className="year-select"
                      value={selectedEggItem}
                      onChange={(e) => setSelectedEggItem(e.target.value)}
                    >
                      {eggItemNames.map(item => (
                        <option key={item} value={item}>{tItem(item)}</option>
                      ))}
                      <option value="ALL">All Egg Types</option>
                    </select>
                  </div>
                )}
              </div>
              <PriceLineChart
                prices={eggPrices}
                priceType="EGG"
                selectedYears={yearOnYearMode ? selectedYears : (selectedYear ? [selectedYear] : undefined)}
                onPointClick={handleChartPointClick}
              />
            </div>
            <div className="chart-pane">
              <div className="pane-header pane-header-row">
                <div>
                  <h2>
                    {t('prices.feedPrices')} ({feedDisplayUnit === 'PER_KG' ? '₹/kg' : `₹/${FEED_BAG_WEIGHT_KG}kg bag`})
                  </h2>
                  <p className="pane-subtitle">
                    {yearOnYearMode 
                      ? `Year-on-year comparison: ${selectedYears.join(' vs ')}`
                      : selectedYear 
                        ? `Price trends for ${selectedYear}`
                        : selectedFeedItem === 'ALL'
                          ? 'Price trends over time for all feed types'
                          : `Price trend for ${selectedFeedItem || 'feed'}`
                    }
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  {canManageTenantUnit && (
                    <div className="view-toggle" role="group" aria-label="Feed price display unit">
                      <button
                        type="button"
                        disabled={savingFeedUnit}
                        className={feedDisplayUnit === 'PER_BAG' ? 'active' : ''}
                        onClick={() => handleFeedDisplayUnitChange('PER_BAG')}
                      >
                        Per Bag (75kg)
                      </button>
                      <button
                        type="button"
                        disabled={savingFeedUnit}
                        className={feedDisplayUnit === 'PER_KG' ? 'active' : ''}
                        onClick={() => handleFeedDisplayUnitChange('PER_KG')}
                      >
                        Per Kg
                      </button>
                    </div>
                  )}
                  {feedItemNames.length > 0 && (
                    <div className="pane-filter-control">
                      <label htmlFor="feed-item-select">Feed Type:</label>
                      <select
                        id="feed-item-select"
                        aria-label="Select Feed Type"
                        className="year-select"
                        value={selectedFeedItem}
                        onChange={(e) => setSelectedFeedItem(e.target.value)}
                      >
                        {feedItemNames.map(item => (
                          <option key={item} value={item}>{tItem(item)}</option>
                        ))}
                        <option value="ALL">All Feed Types</option>
                      </select>
                    </div>
                  )}
                </div>
              </div>
              <PriceLineChart
                prices={displayFeedPrices}
                priceType="FEED"
                selectedYears={yearOnYearMode ? selectedYears : (selectedYear ? [selectedYear] : undefined)}
                onPointClick={handleChartPointClick}
              />
            </div>
          </div>

          {feedValidation && Array.isArray(feedValidation.rows) && feedValidation.rows.length > 0 && (() => {
            const visibleRows = feedValidation.rows.filter((row) => {
              if (!selectedYear) return true;
              return row.transaction_date.startsWith(String(selectedYear));
            });
            if (visibleRows.length === 0) return null;
            const alignedCount = visibleRows.filter((r) => r.status === 'ALIGNED').length;
            const mismatchCount = visibleRows.filter((r) => r.status === 'MISMATCH').length;
            const missingCount = visibleRows.filter((r) => r.status === 'NO_SHEET_RATE').length;
            return (
              <div className="chart-pane" style={{ marginTop: '1.5rem' }}>
                <div className="pane-header pane-header-row">
                  <div>
                    <h2>Feed Price Alignment (Ledger vs Rate Sheet)</h2>
                    <p className="pane-subtitle">
                      Compares monthly ledger feed purchase rates (₹/kg) against stored feed sheet bag rates (÷ 75).
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <span className="status-badge" style={{ background: '#dcfce7', color: '#166534', padding: '0.25rem 0.6rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: 600 }}>
                      Aligned: {alignedCount}
                    </span>
                    <span className="status-badge" style={{ background: '#fee2e2', color: '#991b1b', padding: '0.25rem 0.6rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: 600 }}>
                      Mismatch: {mismatchCount}
                    </span>
                    <span className="status-badge" style={{ background: '#f1f5f9', color: '#475569', padding: '0.25rem 0.6rem', borderRadius: '999px', fontSize: '0.85rem', fontWeight: 600 }}>
                      No Sheet Rate: {missingCount}
                    </span>
                  </div>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table className="prices-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Feed Type</th>
                        <th>Ledger ₹/kg</th>
                        <th>Sheet Bag Rate</th>
                        <th>Sheet ₹/kg (÷ 75)</th>
                        <th>Diff</th>
                        <th>Status</th>
                        {canEdit && <th>Actions</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {visibleRows.slice(0, 25).map((row) => (
                        <tr key={row.transaction_id}>
                          <td>{row.transaction_date}</td>
                          <td>{tItem(row.item_name)}</td>
                          <td>₹{row.ledger_rate_per_kg.toFixed(2)}</td>
                          <td>{row.sheet_bag_rate ? `₹${row.sheet_bag_rate.toFixed(2)} (${row.sheet_date})` : '-'}</td>
                          <td>{row.sheet_rate_per_kg ? `₹${row.sheet_rate_per_kg.toFixed(2)}` : '-'}</td>
                          <td>{row.sheet_rate_per_kg && row.diff_per_kg !== undefined ? `₹${row.diff_per_kg.toFixed(2)}` : '-'}</td>
                          <td>
                            <span
                              style={{
                                padding: '0.2rem 0.55rem',
                                borderRadius: '999px',
                                fontSize: '0.78rem',
                                fontWeight: 600,
                                background:
                                  row.status === 'ALIGNED'
                                    ? '#dcfce7'
                                    : row.status === 'MISMATCH'
                                      ? '#fee2e2'
                                      : '#f1f5f9',
                                color:
                                  row.status === 'ALIGNED'
                                    ? '#166534'
                                    : row.status === 'MISMATCH'
                                      ? '#991b1b'
                                      : '#475569',
                              }}
                            >
                              {row.status}
                            </span>
                          </td>
                          {canEdit && (
                            <td>
                              {row.status === 'NO_SHEET_RATE' ? (
                                <button
                                  type="button"
                                  className="edit-btn"
                                  onClick={() => handleAddFromValidationRow(row)}
                                  title="Add sheet rate entry from ledger rate"
                                >
                                  + Add Sheet Rate
                                </button>
                              ) : row.sheet_price_id ? (
                                <div className="action-buttons">
                                  <button
                                    type="button"
                                    className="edit-btn"
                                    onClick={() => handleEditFromValidationRow(row)}
                                    title="Edit matched sheet rate"
                                  >
                                    ✏️
                                  </button>
                                  <button
                                    type="button"
                                    className="delete-btn"
                                    onClick={() => handleDelete(row.sheet_price_id!)}
                                    title="Delete matched sheet rate"
                                  >
                                    🗑️
                                  </button>
                                </div>
                              ) : (
                                '-'
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </>
      ) : (
        <div className="table-panes">
          <div className="table-pane">
            <div className="pane-header">
              <h2>{t('prices.eggPrices')}</h2>
            </div>
            <div className="price-groups">
              {Object.entries(groupedPrices)
                .filter(([key]) => key.startsWith('EGG-'))
                .map(([key, items]) => {
                  const [, itemName] = key.split('-');
                  const sortedItems = items
                    .slice()
                    .sort((a, b) => parseDateValue(b.price_date).getTime() - parseDateValue(a.price_date).getTime());
                  return (
                    <div key={key} className="price-group">
                      <h3>
                        {tItem(itemName)}
                        {items.some(p => p.id === 0) && (
                          <span className="monthly-avg-badge">(Monthly Averages)</span>
                        )}
                      </h3>
                      <div className="price-mobile-cards">
                        {sortedItems.map((price, idx) => {
                          const rowKey = price.id || `calc-${idx}-${price.price_date}`;
                          const isCalculated = price.id === 0;
                          return (
                            <div key={rowKey} className="price-mobile-card">
                              <div className="price-mobile-header">
                                <span className="price-mobile-date">{formatPriceDate(price)}</span>
                                <span className="price-mobile-value">₹{price.price.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                              </div>
                              <div className="price-mobile-created">
                                {formatCreatedAt(price)}
                              </div>
                              {canEdit && !isCalculated && (
                                <div className="price-mobile-actions">
                                  <button
                                    onClick={() => handleEdit(price)}
                                    className="edit-btn"
                                    title="Edit"
                                  >
                                    ✏️ Edit
                                  </button>
                                  <button
                                    onClick={() => handleDelete(price.id)}
                                    className="delete-btn"
                                    title="Delete"
                                  >
                                    🗑️ Delete
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      <div className="price-table-wrapper">
                        <table>
                          <thead>
                            <tr>
                              <th>Date</th>
                              <th>Price (₹)</th>
                              <th>Created At</th>
                              {canEdit && <th>Actions</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {sortedItems.map((price, idx) => {
                              const rowKey = price.id || `calc-${idx}-${price.price_date}`;
                              const isCalculated = price.id === 0;
                              return (
                                <tr key={rowKey}>
                                  <td>{formatPriceDate(price)}</td>
                                  <td>₹{price.price.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                                  <td>
                                    {isCalculated ? (
                                      <span className="calculated-badge">Monthly Average</span>
                                    ) : (
                                      formatCreatedAt(price)
                                    )}
                                  </td>
                                  {canEdit && (
                                    <td>
                                      {!isCalculated && (
                                        <div className="action-buttons">
                                          <button
                                            onClick={() => handleEdit(price)}
                                            className="edit-btn"
                                            title="Edit"
                                          >
                                            ✏️
                                          </button>
                                          <button
                                            onClick={() => handleDelete(price.id)}
                                            className="delete-btn"
                                            title="Delete"
                                          >
                                            🗑️
                                          </button>
                                        </div>
                                      )}
                                    </td>
                                  )}
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
          <div className="table-pane">
            <div className="pane-header pane-header-row">
              <h2>
                {t('prices.feedPrices')} ({feedDisplayUnit === 'PER_KG' ? '₹/kg' : `₹/${FEED_BAG_WEIGHT_KG}kg bag`})
              </h2>
              {canManageTenantUnit && (
                <div className="view-toggle" role="group" aria-label="Feed price display unit">
                  <button
                    type="button"
                    disabled={savingFeedUnit}
                    className={feedDisplayUnit === 'PER_BAG' ? 'active' : ''}
                    onClick={() => handleFeedDisplayUnitChange('PER_BAG')}
                  >
                    Per Bag (75kg)
                  </button>
                  <button
                    type="button"
                    disabled={savingFeedUnit}
                    className={feedDisplayUnit === 'PER_KG' ? 'active' : ''}
                    onClick={() => handleFeedDisplayUnitChange('PER_KG')}
                  >
                    Per Kg
                  </button>
                </div>
              )}
            </div>
            <div className="price-groups">
              {Object.entries(groupedPrices)
                .filter(([key]) => key.startsWith('FEED-'))
                .map(([key, items]) => {
                  const [, itemName] = key.split('-');
                  const sortedItems = items
                    .slice()
                    .sort((a, b) => parseDateValue(b.price_date).getTime() - parseDateValue(a.price_date).getTime());
                  return (
                    <div key={key} className="price-group">
                      <h3>{tItem(itemName)}</h3>
                      <div className="price-mobile-cards">
                        {sortedItems.map((price) => (
                          <div key={price.id} className="price-mobile-card">
                            <div className="price-mobile-header">
                              <span className="price-mobile-date">{formatPriceDate(price)}</span>
                              <span className="price-mobile-value">
                                ₹{toDisplayFeedPrice(price.price, feedDisplayUnit).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                              </span>
                            </div>
                            <div className="price-mobile-created">{formatCreatedAt(price)}</div>
                            {canEdit && (
                              <div className="price-mobile-actions">
                                <button
                                  onClick={() => handleEdit(price)}
                                  className="edit-btn"
                                  title="Edit"
                                >
                                  ✏️ Edit
                                </button>
                                <button
                                  onClick={() => handleDelete(price.id)}
                                  className="delete-btn"
                                  title="Delete"
                                >
                                  🗑️ Delete
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                      <div className="price-table-wrapper">
                        <table>
                          <thead>
                            <tr>
                              <th>Date</th>
                              <th>{feedDisplayUnit === 'PER_KG' ? 'Price (₹/kg)' : `Price (₹/${FEED_BAG_WEIGHT_KG}kg bag)`}</th>
                              <th>Created At</th>
                              {canEdit && <th>Actions</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {sortedItems.map((price) => (
                              <tr key={price.id}>
                                <td>{formatPriceDate(price)}</td>
                                <td>
                                  ₹{toDisplayFeedPrice(price.price, feedDisplayUnit).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                                </td>
                                <td>{formatCreatedAt(price)}</td>
                                {canEdit && (
                                  <td>
                                    <div className="action-buttons">
                                      <button
                                        onClick={() => handleEdit(price)}
                                        className="edit-btn"
                                        title="Edit"
                                      >
                                        ✏️
                                      </button>
                                      <button
                                        onClick={() => handleDelete(price.id)}
                                        className="delete-btn"
                                        title="Delete"
                                      >
                                        🗑️
                                      </button>
                                    </div>
                                  </td>
                                )}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default PriceHistoryPage;
