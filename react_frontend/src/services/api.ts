import axios from 'axios';
import { getOrCreateDeviceId } from '../utils/deviceId';

const API_URL = process.env.REACT_APP_API_URL || 'http://localhost:8080/api';

function randomHex(byteLen: number): string {
  const arr = new Uint8Array(byteLen);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < byteLen; i += 1) {
      arr[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

function attachDeviceId(config: { headers: import('axios').AxiosRequestHeaders }) {
  config.headers.set('X-Device-Id', getOrCreateDeviceId());
  const traceId = randomHex(16);
  const spanId = randomHex(8);
  config.headers.set('traceparent', `00-${traceId}-${spanId}-01`);
  config.headers.set('X-Correlation-ID', traceId);
}

const api = axios.create({
  baseURL: API_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

const refreshClient = axios.create({
  baseURL: API_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Add token to requests
api.interceptors.request.use((config) => {
  attachDeviceId(config);
  const token = localStorage.getItem('token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

refreshClient.interceptors.request.use((config) => {
  attachDeviceId(config);
  return config;
});

let isRefreshing = false;
let pendingRefreshResolvers: Array<(token: string | null) => void> = [];

function notifyRefreshSubscribers(token: string | null) {
  pendingRefreshResolvers.forEach((resolver) => resolver(token));
  pendingRefreshResolvers = [];
}

// Handle token expiration with refresh flow
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest: any = error.config || {};
    const isLoginRoute = originalRequest?.url?.includes('/auth/login') || originalRequest?.url?.includes('/auth/verify-otp');
    const isRefreshRoute = originalRequest?.url?.includes('/auth/refresh');

    if (error.response?.status === 401 && !originalRequest?._retry && !isLoginRoute && !isRefreshRoute) {
      originalRequest._retry = true;

      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          pendingRefreshResolvers.push((newToken) => {
            if (!newToken) {
              reject(error);
              return;
            }
            originalRequest.headers = originalRequest.headers || {};
            originalRequest.headers.Authorization = `Bearer ${newToken}`;
            resolve(api(originalRequest));
          });
        });
      }

      isRefreshing = true;
      try {
        const refreshResponse = await refreshClient.post<{ success: boolean; data: { token: string } }>('/auth/refresh');
        const newToken = refreshResponse.data?.data?.token;
        if (!newToken) {
          throw new Error('No token in refresh response');
        }
        localStorage.setItem('token', newToken);
        notifyRefreshSubscribers(newToken);
        originalRequest.headers = originalRequest.headers || {};
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        return api(originalRequest);
      } catch (refreshError) {
        notifyRefreshSubscribers(null);
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        localStorage.removeItem('currentTenant');
        window.location.href = '/login';
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }
    return Promise.reject(error);
  }
);

// Types
export interface User {
  user_id: number;
  email: string;
  full_name: string;
  preferred_language?: 'en' | 'ta' | string;
  tenants: TenantInfo[];
}

export interface TenantInfo {
  tenant_id: string;
  name: string;
  role: string;
  is_owner: boolean;
}

export interface Tenant {
  id: string;
  parent_id?: string;
  name: string;
  location?: string;
  country_code: string;
  currency: string;
  number_format: string;
  date_format: string;
  timezone: string;
  financial_year_start_month?: number;
  capacity?: number;
  age_category_chick_max_weeks?: number;
  age_category_grower_max_weeks?: number;
  age_category_prelayer_max_weeks?: number;
  feed_price_display_unit?: 'PER_BAG' | 'PER_KG';
  refresh_ttl_without_remember_hours?: number;
  refresh_ttl_with_remember_days?: number;
  created_at: string;
  updated_at: string;
}

export interface LoginRequest {
  email?: string;
  phone?: string;
  password: string;
  remember_me?: boolean;
}

export interface LoginResponse {
  token: string;
  user_id: number;
  email: string;
  phone?: string;
  full_name: string;
  preferred_language?: 'en' | 'ta' | string;
  must_set_password?: boolean;
  tenants: TenantInfo[];
}

export interface Transaction {
  id: number;
  tenant_id: string;
  transaction_date: string;
  transaction_type: string;
  category: string;
  item_name?: string;
  quantity?: number;
  unit?: string;
  rate?: number;
  amount: number;
  notes?: string;
  payment_date?: string;     // Date when payment was made (defaults to transaction_date)
  period_month?: string;      // Month the payment is for (first day of month)
  period_week?: number;       // Week number within the payment period (optional)
  period_days?: number;       // Number of days the payment covers (optional)
  status: string;
  submitted_by_user_id?: number;
  approved_by_user_id?: number;
  approved_at?: string;
  created_at: string;
  updated_at: string;
}

export interface HenBatch {
  id: number;
  tenant_id: string;
  batch_name: string;
  initial_count: number;
  current_count: number;
  age_weeks: number;
  age_days: number;
  date_added: string;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface HenBatchSale {
  id: number;
  batch_id: number;
  sale_date: string;
  count: number;
  price_per_hen: number;
  total_amount: number;
  notes?: string;
  recorded_by_user_id?: number;
  created_at: string;
}

export interface Employee {
  id: number;
  tenant_id: string;
  full_name: string;
  phone?: string;
  email?: string;
  address?: string;
  designation?: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface FlockAlert {
  code: string;
  severity: 'warning' | 'info' | string;
  stage?: string;
  feed_tonne?: number;
  feed_amount?: number;
  estimated_current_age_weeks?: number;
  layer_feed_grams_per_hen_day?: number;
  benchmark_min_grams?: number;
  benchmark_max_grams?: number;
}

export interface EnhancedMonthlySummary {
  year: number;
  month: number;
  total_eggs_sold: number;
  egg_breakdown: Array<{ type: string; quantity: number; amount?: number }>;
  total_egg_price: number;
  feed_purchased_tonne: number;
  feed_breakdown: Array<{ type: string; quantity: number; amount?: number; stage?: string; stage_label?: string }>;
  total_feed_price: number;
  layer_feed_price?: number;
  layer_feed_tonne?: number;
  rearing_feed_price?: number;
  rearing_feed_tonne?: number;
  chick_feed_price?: number;
  grower_feed_price?: number;
  prelayer_feed_price?: number;
  total_medicines: number;
  medicine_breakdown?: Array<{ type: string; quantity: number; amount: number }>;
  other_expenses?: number;
  labor_expenses?: number;
  other_income?: number;
  hen_sale_income?: number;
  total_discounts?: number;
  total_tds?: number;
  total_payments?: number;
  payment_breakdown?: Array<{ type: string; amount: number }>;
  opening_balance?: number;
  closing_balance?: number;
  flock_operating_profit?: number;
  ledger_net_profit?: number;
  farm_net_profit?: number;
  chick_stage_expense?: {
    enabled: boolean;
    batch_id?: number;
    batch_name?: string;
    monthly_total: number;
    monthly_chick_stage: number;
    monthly_grower_stage: number;
    monthly_prelayer_stage: number;
    total_till_25_weeks: number;
    total_till_25_weeks_chick: number;
    total_till_25_weeks_grower: number;
    total_till_25_weeks_prelayer: number;
  };
  net_profit: number;
  estimated_hens: number;
  actual_head_count?: number;
  using_actual_count?: boolean;
  laying_age_weeks?: number;
  egg_percentage: number;
  egg_selling_price_per_egg?: number;
  layer_feed_cost_per_egg?: number;
  all_in_cost_per_egg?: number;
  net_profit_per_egg?: number;
  eggs_per_kg_layer_feed?: number;
  layer_feed_grams_per_hen_per_day?: number;
  flock_alerts?: FlockAlert[];
  age_bracket_yields?: Array<{
    bracket: string;
    label: string;
    matched_egg_type: string;
    hen_count: number;
    share_pct: number;
    yield_pct: number;
  }>;
  batch_yields?: Array<{
    batch_id: number;
    batch_name: string;
    age_weeks: number;
    hen_count: number;
    bracket: string;
    matched_egg_type: string;
    estimated_yield_pct: number;
  }>;
}

export interface YearlySummary {
  period_type?: 'calendar' | 'financial';
  period_label?: string;
  period_start?: string;
  period_end?: string;
  financial_year_start_month?: number;
  year: number;
  total_sales: number;
  total_expense: number;
  net_profit: number;
}

export interface DateRangeSummary {
  start_date: string;
  end_date: string;
  total_sales: number;
  total_expense: number;
  net_profit: number;
}

export interface SendOTPRequest {
  phone: string;
  country_code?: string;
  tenant_id?: string;
}

export interface SendOTPResponse {
  success: boolean;
  message: string;
  phone: string;
  expires_in: number;
}

export interface VerifyOTPRequest {
  phone: string;
  code: string;
  remember_me?: boolean;
}

export interface CountryCodeInfo {
  country_code: string;
  country_name: string;
}

// API Functions
export const authAPI = {
  login: async (data: LoginRequest): Promise<LoginResponse> => {
    const response = await api.post<{ success: boolean; data: LoginResponse }>('/auth/login', data);
    return response.data.data || response.data as any;
  },
  sendOTP: async (data: SendOTPRequest): Promise<SendOTPResponse> => {
    const response = await api.post<SendOTPResponse>('/auth/send-otp', data);
    return response.data;
  },
  verifyOTP: async (data: VerifyOTPRequest): Promise<LoginResponse> => {
    const response = await api.post<{ success: boolean; data: LoginResponse }>('/auth/verify-otp', data);
    return response.data.data || response.data as any;
  },
  loginWithMagicLink: async (data: {
    token: string;
    phone?: string;
    email?: string;
    password?: string;
    full_name?: string;
    remember_me?: boolean;
  }): Promise<LoginResponse> => {
    const response = await api.post<{ success: boolean; data: LoginResponse }>('/auth/magic-login', data);
    return response.data.data || response.data as any;
  },
  refreshToken: async (): Promise<string> => {
    const response = await refreshClient.post<{ success: boolean; data: { token: string } }>('/auth/refresh');
    return response.data?.data?.token;
  },
  logout: async (): Promise<void> => {
    await refreshClient.post('/auth/logout');
  },
  getCountryCodes: async (): Promise<CountryCodeInfo[]> => {
    const response = await api.get<{ success: boolean; data: CountryCodeInfo[] }>('/auth/country-codes');
    return response.data.data || [];
  },
};

export const transactionsAPI = {
  getTransactions: async (params?: {
    start_date?: string;
    end_date?: string;
    category?: string;
    status?: string;
    transaction_type?: string;
  }) => {
    const response = await api.get<{ success: boolean; data: Transaction[] }>('/transactions', { params });
    return response.data.data;
  },
  getTransaction: async (id: number) => {
    const response = await api.get<{ success: boolean; data: Transaction }>(`/transactions/${id}`);
    return response.data.data;
  },
  createTransaction: async (data: Partial<Transaction>) => {
    const response = await api.post<{ success: boolean; data: Transaction }>('/transactions', data);
    return response.data.data;
  },
  updateTransaction: async (id: number, data: Partial<Transaction>) => {
    const response = await api.put<{ success: boolean; data: Transaction }>(`/transactions/${id}`, data);
    return response.data.data;
  },
  deleteTransaction: async (id: number) => {
    await api.delete(`/transactions/${id}`);
  },
  submitTransaction: async (id: number) => {
    const response = await api.post<{ success: boolean; data: Transaction }>(`/transactions/${id}/submit`);
    return response.data.data;
  },
  approveTransaction: async (id: number) => {
    const response = await api.post<{ success: boolean; data: Transaction }>(`/transactions/${id}/approve`);
    return response.data.data;
  },
  rejectTransaction: async (id: number) => {
    const response = await api.post<{ success: boolean; data: Transaction }>(`/transactions/${id}/reject`);
    return response.data.data;
  },
};

export const henBatchesAPI = {
  getHenBatches: async () => {
    const response = await api.get<{ success: boolean; data: HenBatch[] | null }>('/hen-batches');
    // Ensure we always return an array, never null or undefined
    return response.data.data || [];
  },
  getHenBatch: async (id: number) => {
    const response = await api.get<{ success: boolean; data: HenBatch }>(`/hen-batches/${id}`);
    return response.data.data;
  },
  createHenBatch: async (data: Partial<HenBatch>) => {
    const response = await api.post<{ success: boolean; data: HenBatch }>('/hen-batches', data);
    return response.data.data;
  },
  updateHenBatch: async (id: number, data: Partial<HenBatch>) => {
    const response = await api.put<{ success: boolean; data: HenBatch }>(`/hen-batches/${id}`, data);
    return response.data.data;
  },
  deleteHenBatch: async (id: number) => {
    const response = await api.delete<{ success: boolean; message: string }>(`/hen-batches/${id}`);
    return response.data;
  },
  createMortality: async (data: {
    batch_id: number;
    mortality_date: string;
    count: number;
    reason?: string;
    notes?: string;
  }) => {
    const response = await api.post<{ success: boolean; message: string }>('/hen-batches/mortality', data);
    return response.data;
  },
  getMortalityHistory: async (batchId: number) => {
    const response = await api.get<{ success: boolean; data: MortalityRecord[] }>(`/hen-batches/${batchId}/mortality`);
    return response.data.data;
  },
  createSale: async (data: {
    batch_id: number;
    sale_date: string;
    count: number;
    price_per_hen: number;
    notes?: string;
  }) => {
    const response = await api.post<{ success: boolean; message: string; data: HenBatchSale }>('/hen-batches/sales', data);
    return response.data;
  },
  getSalesHistory: async (batchId: number) => {
    const response = await api.get<{ success: boolean; data: HenBatchSale[] }>(`/hen-batches/${batchId}/sales`);
    return response.data.data || [];
  },
};

export interface MortalityRecord {
  id: number;
  batch_id: number;
  mortality_date: string;
  count: number;
  reason?: string;
  notes?: string;
  recorded_by_user_id?: number;
  created_at: string;
}

export const employeesAPI = {
  getEmployees: async (params?: { is_active?: boolean }) => {
    const response = await api.get<{ success: boolean; data: Employee[] }>('/employees', { params });
    return response.data.data;
  },
  getEmployee: async (id: number) => {
    const response = await api.get<{ success: boolean; data: Employee }>(`/employees/${id}`);
    return response.data.data;
  },
  createEmployee: async (data: Partial<Employee>) => {
    const response = await api.post<{ success: boolean; data: Employee }>('/employees', data);
    return response.data.data;
  },
  updateEmployee: async (id: number, data: Partial<Employee>) => {
    const response = await api.put<{ success: boolean; data: Employee }>(`/employees/${id}`, data);
    return response.data.data;
  },
};

export interface MonthlyBreakdown {
  category: string;
  year: number;
  month: number;
  transactions: Transaction[];
  grouped_by_date: Array<{
    date: string;
    transactions: Transaction[];
    total_amount: number;
  }>;
  average_price: number;
  total_count: number;
}

export const analyticsAPI = {
  getEnhancedMonthlySummary: async (year: number, month: number) => {
    const response = await api.get<{ success: boolean; data: EnhancedMonthlySummary[] }>(
      '/analytics/enhanced-monthly-summary',
      { params: { year, month } }
    );
    return response.data.data[0];
  },
  getAllYearsSummary: async () => {
    const response = await api.get<{ success: boolean; data: YearlySummary[] }>('/analytics/all-years-summary');
    return response.data.data;
  },
  getYearlyPeriodSummary: async (periodType: 'calendar' | 'financial', fyStartMonth?: number) => {
    const params: Record<string, any> = { period_type: periodType };
    if (fyStartMonth) params.fy_start_month = fyStartMonth;
    const response = await api.get<{ success: boolean; data: YearlySummary[] }>(
      '/analytics/yearly-period-summary',
      { params }
    );
    return response.data.data;
  },
  getDateRangeSummary: async (startDate: string, endDate: string) => {
    const response = await api.get<{ success: boolean; data: DateRangeSummary }>(
      '/analytics/date-range-summary',
      { params: { start_date: startDate, end_date: endDate } }
    );
    return response.data.data;
  },
  getMonthlyBreakdown: async (year: number, month: number, category: string) => {
    const response = await api.get<{ success: boolean; data: MonthlyBreakdown }>(
      '/analytics/monthly-breakdown',
      { params: { year, month, category } }
    );
    return response.data.data;
  },
  getLatestDataMonth: async (): Promise<{ has_data: boolean; year?: number; month?: number; source?: string }> => {
    const response = await api.get<{ success: boolean; data: { has_data: boolean; year?: number; month?: number; source?: string } }>(
      '/analytics/latest-data-month'
    );
    return response.data.data;
  },
};

export interface TenantItem {
  id: number;
  tenant_id: string;
  category: string;
  item_name: string;
  display_order: number;
  is_active: boolean;
}

export const tenantItemsAPI = {
  getTenantItems: async (category?: string) => {
    const params: any = {};
    if (category) {
      params.category = category;
    }
    const response = await api.get<{ success: boolean; data: TenantItem[] }>('/tenants/items', { params });
    return response.data.data;
  },
};

// User management types
export interface TenantUser {
  id: number;
  email: string;
  phone: string;
  full_name: string;
  is_active: boolean;
  role: string;
  is_owner: boolean;
  can_view_sensitive_data?: boolean;
  permissions?: string[];
  created_at: string;
  updated_at: string;
}

export interface InvitationInfo {
  id: number;
  tenant_id: string;
  invited_by_user_id: number;
  email: { String: string; Valid: boolean } | null;
  phone: { String: string; Valid: boolean } | null;
  role: string;
  token: string;
  expires_at: string;
  accepted_at?: string | null;
  created_at: string;
}

export interface InviteRequest {
  email?: string;
  phone?: string;
  role: string;
}

export const usersAPI = {
  getUsers: async (): Promise<TenantUser[]> => {
    const response = await api.get<{ success: boolean; data: TenantUser[] }>('/users');
    return response.data.data || [];
  },
  inviteUser: async (data: InviteRequest) => {
    const response = await api.post<{ success: boolean; message: string; data: any }>('/users/invite', data);
    return response.data;
  },
  getInvitations: async (): Promise<InvitationInfo[]> => {
    const response = await api.get<{ success: boolean; data: InvitationInfo[] }>('/users/invitations');
    return response.data.data || [];
  },
  getProfile: async (): Promise<{ user_id: number; email: string; phone: string; full_name: string; preferred_language: string; must_set_password?: boolean; onboarding_version?: number }> => {
    const response = await api.get<{ success: boolean; data: { user_id: number; email: string; phone: string; full_name: string; preferred_language: string; must_set_password?: boolean; onboarding_version?: number } }>('/users/profile');
    return response.data.data;
  },
  generateMagicLink: async (userId: number): Promise<{ invitation_id: number; token: string; magic_login_link: string; phone: string; email: string; expires_at: string }> => {
    const response = await api.post<{ success: boolean; data: { invitation_id: number; token: string; magic_login_link: string; phone: string; email: string; expires_at: string } }>('/users/magic-link', { user_id: userId });
    return response.data.data;
  },
  updateUserRole: async (userId: number, role: string) => {
    const response = await api.put<{ success: boolean; message: string; data: { user_id: number; role: string } }>(`/users/${userId}/role`, { role });
    return response.data;
  },
  removeUser: async (userId: number) => {
    const response = await api.delete<{ success: boolean; message: string }>(`/users/${userId}`);
    return response.data;
  },
  transferOwnership: async (userId: number, stepDownRole: string = 'CO_OWNER') => {
    const response = await api.post<{ success: boolean; message: string; data: { new_owner_id: number; previous_owner_role: string } }>(
      `/users/${userId}/transfer-ownership`,
      { step_down_role: stepDownRole }
    );
    return response.data;
  },
  revokeInvitation: async (invitationId: number) => {
    const response = await api.delete<{ success: boolean; message: string }>(`/users/invitations/${invitationId}`);
    return response.data;
  },
  getMyPermissions: async () => {
    const response = await api.get<{
      success: boolean;
      data: {
        role: string;
        can_view_sensitive_data: boolean;
        can_edit_transactions: boolean;
        can_approve_transactions: boolean;
        can_manage_users: boolean;
        can_view_charts: boolean;
        permissions?: string[];
      };
    }>('/users/my-permissions');
    return response.data.data;
  },
  getManagerPermissions: async () => {
    const response = await api.get<{
      success: boolean;
      data: { can_view_sensitive_data: boolean; can_view_charts: boolean };
    }>('/users/manager-permissions');
    return response.data.data;
  },
  updateManagerPermissions: async (canViewSensitiveData: boolean) => {
    const response = await api.put<{
      success: boolean;
      data: { can_view_sensitive_data: boolean; can_view_charts: boolean };
    }>('/users/manager-permissions', { can_view_sensitive_data: canViewSensitiveData });
    return response.data.data;
  },
  updateUserSensitiveAccess: async (userId: number, canViewSensitiveData: boolean) => {
    const response = await api.put<{
      success: boolean;
      data: { user_id: number; can_view_sensitive_data: boolean };
    }>(`/users/${userId}/sensitive-access`, { can_view_sensitive_data: canViewSensitiveData });
    return response.data.data;
  },
  updateUserPermissions: async (userId: number, permissions: string[]) => {
    const response = await api.put<{
      success: boolean;
      data: { user_id: number; permissions: string[]; can_view_sensitive_data: boolean };
    }>(`/users/${userId}/permissions`, { permissions });
    return response.data.data;
  },
  updateProfile: async (data: { full_name?: string; preferred_language?: string; onboarding_version?: number }) => {
    const response = await api.put<{ success: boolean; message: string; data: { full_name: string; preferred_language: string } }>('/users/profile', data);
    return response.data;
  },
  changePassword: async (data: { current_password?: string; new_password: string; logout_other_devices?: boolean }) => {
    const response = await api.post<{ success: boolean; message: string; data: { revoked_sessions: number } }>('/users/change-password', data);
    return response.data;
  },
  logoutOtherDevices: async () => {
    const response = await api.post<{ success: boolean; message: string; data: { revoked_sessions: number } }>('/users/logout-other-devices');
    return response.data;
  },
};

export const tenantsAPI = {
  getTenant: async (id: string) => {
    const response = await api.get<{ success: boolean; data: Tenant }>(`/tenants/${id}`);
    return response.data.data;
  },
  getTenants: async (tenantId?: string) => {
    const params: any = {};
    if (tenantId) {
      params.tenant_id = tenantId;
    }
    const response = await api.get<{ success: boolean; data: Tenant[] }>('/tenants', { params });
    return response.data.data;
  },
  updateTenant: async (id: string, data: Partial<Tenant>) => {
    const response = await api.put<{ success: boolean; data: Tenant }>(`/tenants/${id}`, data);
    return response.data.data;
  },
};

export interface DocumentUploadRecord {
  id: number;
  tenant_id: string;
  s3_bucket: string;
  s3_key: string;
  s3_version_id?: string;
  file_name: string;
  file_type: 'LEDGER_PDF' | 'FEED_PRICE_IMAGE' | 'PARSED_EXCEL' | string;
  content_type?: string;
  file_size: number;
  sha256_hash: string;
  document_year?: number;
  document_month?: number;
  upload_source: string;
  upload_status: 'UPLOADED' | 'PARSING' | 'PARSED' | 'COMMITTED' | 'ARCHIVED' | 'ERROR' | string;
  parse_result?: any;
  error_message?: string;
  uploaded_by_user_id?: number;
  ledger_parse_id?: number;
  download_url?: string;
  created_at: string;
  updated_at: string;
}

export interface ReconcileItem {
  id?: number;
  date: string;
  category: string;
  item_name: string;
  quantity: number;
  amount: number;
  source: string;
}

export interface ReconciliationMatch {
  status: 'EXACT_MATCH' | 'DATE_SHIFT' | 'MISMATCH' | 'LEDGER_ONLY' | 'DAILY_LOG_ONLY';
  color: 'green' | 'yellow' | 'red';
  date_diff_days?: number;
  default_resolution: string;
  ledger_item?: ReconcileItem;
  daily_log_item?: ReconcileItem;
}

export interface ReconciliationReport {
  summary: {
    exact_match: number;
    date_shift: number;
    mismatch: number;
    ledger_only: number;
    daily_log_only: number;
  };
  matches: ReconciliationMatch[];
}

export const adminAPI = {
  uploadLedger: async (
    file: File,
    commit = false,
    options?: { async?: boolean; fileType?: string; year?: number; month?: number }
  ) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('commit', String(commit));
    if (options?.async) {
      formData.append('async', 'true');
    }
    if (options?.fileType) {
      formData.append('file_type', options.fileType);
    }
    if (options?.year) {
      formData.append('year', String(options.year));
    }
    if (options?.month) {
      formData.append('month', String(options.month));
    }
    const query = new URLSearchParams({
      commit: String(commit),
      ...(options?.async ? { async: 'true' } : {}),
    });
    const response = await api.post<{ success: boolean; data: any }>(
      `/admin/upload-ledger?${query.toString()}`,
      formData,
      {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      }
    );
    return response.data.data;
  },
  listUploads: async (params?: { file_type?: string; year?: string }) => {
    const response = await api.get<{ success: boolean; data: DocumentUploadRecord[] }>(
      '/admin/uploads',
      { params }
    );
    return response.data.data || [];
  },
  getUploadStatus: async (id: number) => {
    const response = await api.get<{ success: boolean; data: DocumentUploadRecord }>(
      `/admin/uploads/${id}`
    );
    return response.data.data;
  },
  openUploadFile: async (id: number) => {
    // Open the tab synchronously during the user click gesture to avoid browser popup blockers across await.
    const popup = window.open('', '_blank');
    if (popup) {
      popup.opener = null;
    }

    try {
      const response = await api.get(`/admin/uploads/${id}/file`, { responseType: 'blob' });
      const contentType =
        response.headers?.['content-type'] || response.data?.type || 'application/octet-stream';
      const blob =
        response.data instanceof Blob ? response.data : new Blob([response.data], { type: contentType });
      const blobUrl = URL.createObjectURL(blob);

      if (popup && !popup.closed) {
        popup.location.href = blobUrl;
      } else {
        const link = document.createElement('a');
        link.href = blobUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    } catch (err) {
      if (popup && !popup.closed) {
        popup.close();
      }
      throw err;
    }
  },
  reconcileUpload: async (id: number): Promise<ReconciliationReport> => {
    const response = await api.get<{ success: boolean; data: ReconciliationReport }>(
      `/admin/uploads/${id}/reconcile`
    );
    return response.data.data;
  },
  commitUpload: async (
    id: number,
    importMode: 'append_file' | 'replace_month' = 'append_file',
    supersedeDailyLogIds?: number[]
  ) => {
    const payload: any = { import_mode: importMode };
    if (supersedeDailyLogIds && supersedeDailyLogIds.length > 0) {
      payload.supersede_daily_log_ids = supersedeDailyLogIds;
    }
    const response = await api.post<{ success: boolean; data: any }>(
      `/admin/uploads/${id}/commit`,
      payload
    );
    return response.data.data;
  },
};

export interface FeedPriceValidationRow {
  transaction_id: number;
  transaction_date: string;
  item_name: string;
  quantity: number;
  amount: number;
  ledger_rate_per_kg: number;
  sheet_price_id?: number;
  sheet_date?: string;
  sheet_bag_rate?: number;
  sheet_rate_per_kg?: number;
  diff_per_kg?: number;
  diff_pct?: number;
  status: 'ALIGNED' | 'MISMATCH' | 'NO_SHEET_RATE';
}

export interface FeedPriceValidationSummary {
  total: number;
  aligned: number;
  mismatch: number;
  no_sheet_rate: number;
}

export interface FeedPriceValidationResult {
  summary: FeedPriceValidationSummary;
  rows: FeedPriceValidationRow[];
}

export const pricesAPI = {
  getFeedValidation: async (year?: number | null, month?: number | null): Promise<FeedPriceValidationResult> => {
    const params: Record<string, number> = {};
    if (year) params.year = year;
    if (month) params.month = month;
    const response = await api.get<{ success: boolean; data: FeedPriceValidationResult }>(
      '/prices/feed-validation',
      { params }
    );
    return response.data.data;
  },
};

export interface DailyLogSubmission {
  id: number;
  tenant_id: string;
  log_type: 'EGG_SALE' | 'FEED_PURCHASE' | 'EXPENSE' | 'MORTALITY';
  log_date: string;
  category: string;
  item_name: string;
  quantity: number;
  unit: string;
  rate: number;
  amount: number;
  hen_batch_id?: number;
  notes?: string;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'RECONCILED';
  submitted_by_user_id: number;
  submitted_by_name?: string;
  reviewed_by_user_id?: number;
  reviewed_at?: string;
  review_notes?: string;
  created_at: string;
}

export const dailyLogsAPI = {
  list: async (status?: string): Promise<DailyLogSubmission[]> => {
    const params = status ? { status } : undefined;
    const response = await api.get<{ success: boolean; data: DailyLogSubmission[] }>('/daily-logs', { params });
    return response.data.data || [];
  },
  submit: async (payload: {
    log_type: 'EGG_SALE' | 'FEED_PURCHASE' | 'EXPENSE' | 'MORTALITY';
    log_date: string;
    category?: string;
    item_name?: string;
    quantity?: number;
    unit?: string;
    rate?: number;
    amount?: number;
    hen_batch_id?: number;
    notes?: string;
  }): Promise<{ id: number; status: string }> => {
    const response = await api.post<{ success: boolean; data: { id: number; status: string } }>('/daily-logs', payload);
    return response.data.data;
  },
  approve: async (id: number): Promise<void> => {
    await api.post(`/daily-logs/${id}/approve`);
  },
  reject: async (id: number, review_notes?: string): Promise<void> => {
    await api.post(`/daily-logs/${id}/reject`, { review_notes });
  },
};

export function hasPermission(perms: string[] | undefined, required: string): boolean {
  if (!perms || perms.length === 0) return false;
  const req = required.trim().toLowerCase();
  const impliedManage = req.startsWith('read:') ? `manage:${req.slice(5)}` : '';
  return perms.some((p) => {
    const norm = p.trim().toLowerCase();
    return norm === req || (impliedManage !== '' && norm === impliedManage);
  });
}

export default api;


