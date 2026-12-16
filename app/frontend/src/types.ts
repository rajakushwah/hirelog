export type AuthUser = {
  user_id: string;
  name: string;
  email: string;
  profile_image?: string | null;
  created_at?: string;
  is_admin?: boolean;
  mfa_enabled?: boolean;
};

export type Application = {
  application_id: string;
  company_name: string;
  company_website?: string;
  job_role: string;
  job_description?: string;
  job_location?: string;
  job_type?: string;
  employment_type?: string;
  applied_date?: string;
  job_source?: string;
  recruiter_name?: string;
  recruiter_email?: string;
  recruiter_phone?: string;
  expected_ctc?: string;
  offered_ctc?: string;
  notice_period?: string;
  application_status: string;
  offer_date?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type Round = {
  round_id: string;
  application_id: string;
  company_name: string;
  job_role?: string;
  round_number: number;
  round_name: string;
  interview_type: string;
  interview_types: string[];
  interview_date?: string | null;
  interview_time?: string;
  duration?: string;
  interviewer_name?: string;
  interviewer_designation?: string;
  interviewer_email?: string;
  interview_platform?: string;
  meeting_link?: string;
  interview_status: string;
  interview_result: string;
  feedback?: string;
  difficulty?: string;
  notes?: string;
  created_at?: string;
  updated_at?: string;
};

export type Question = {
  question_id: string;
  round_id?: string | null;
  application_id?: string | null;
  question: string;
  answer?: string;
  category: string;
  difficulty: string;
  tags?: string[];
  notes?: string;
  created_at?: string;
};

export type DashboardStats = {
  total_companies: number;
  total_applications: number;
  total_interviews_scheduled: number;
  interviews_completed: number;
  interviews_upcoming: number;
  offers: number;
  rejections: number;
  in_progress: number;
  total_questions?: number;
  status_distribution: { status: string; count: number }[];
  applications_by_month: { month: string; count: number }[];
  rounds_by_company: { company: string; count: number }[];
  upcoming_rounds: Round[];
  analytics_locked?: boolean;
};

export type Plan = "free" | "pro";

export type PlanLimits = {
  max_applications: number | null;
  max_file_bytes: number;
  storage_bytes: number;
  exports: boolean;
  analytics: boolean;
  mobile_app: boolean;
};

export type Billing = {
  plan: Plan;
  price_inr: number;
  billing_enabled: boolean;
  limits: PlanLimits;
  free_limits: PlanLimits;
  pro_limits: PlanLimits;
  usage: { applications: number; storage_bytes: number };
  subscription: {
    status: string;
    paid_until?: string | null;
    cancel_at_period_end: boolean;
    comp_reason: string;
    comp_until?: string | null;
  };
};

export type NotificationItem = {
  notification_id: string;
  kind: string;
  title: string;
  body: string;
  link: string;
  count: number;
  created_at: string;
  read_at: string | null;
};

export type NotificationPage = {
  items: NotificationItem[];
  has_more: boolean;
};

export type NotificationPref = {
  kind: string;
  label: string;
  description: string;
  in_app: boolean;
  locked: boolean;
};

export type MfaState = {
  required: boolean;
  enabled: boolean;
  verified: boolean;
};

export type MfaSetup = {
  secret: string;
  uri: string;
  qr: string;
  matrix: string[];
};

export type AppAccessStatus = "none" | "pending" | "approved" | "rejected";

export type AdminBadges = { unread_messages: number; pending_access: number };
export type AdminCount = { label: string; count: number };

export type AdminDayPoint = {
  date: string;
  signups: number;
  active: number;
  applications: number;
  rounds: number;
  questions: number;
  attachments: number;
  downloads: number;
};

export type AdminOverview = {
  days: number;
  users_total: number;
  users_new: number;
  admins: number;
  disabled: number;
  dau: number;
  wau: number;
  mau: number;
  applications: number;
  rounds: number;
  questions: number;
  attachments: number;
  storage_bytes: number;
  offers: number;
  rejections: number;
  status_distribution: AdminCount[];
  interview_results: AdminCount[];
  downloads_total: number;
  downloads_window: number;
  downloaders: number;
  pending_access: number;
  unread_messages: number;
  pro_users: number;
  paying_users: number;
  mrr_inr: number;
  revenue_window_inr: number;
  revenue_total_inr: number;
  series: AdminDayPoint[];
};

export type AdminUser = {
  user_id: string;
  name: string;
  email: string;
  created_at: string;
  last_login_at?: string | null;
  last_active_at?: string | null;
  is_admin: boolean;
  disabled_at?: string | null;
  has_password: boolean;
  google_linked: boolean;
  mfa_enabled: boolean;
  applications: number;
  rounds: number;
  questions: number;
  attachments: number;
  storage_bytes: number;
  apk_downloads: number;
  last_download_at?: string | null;
  plan: Plan;
  plan_source: string;
};

export type AdminUserDetail = AdminUser & {
  offers: number;
  active_sessions: number;
  active_days_30: number;
  app_access: AppAccessStatus;
  subscription_status: string;
  paid_until?: string | null;
  cancel_at_period_end: boolean;
  comp_until?: string | null;
  payments_inr: number;
};

export type AdminUserPage = { items: AdminUser[]; total: number };

export type AdminAccessRequest = {
  user_id: string;
  name: string;
  email: string;
  status: Exclude<AppAccessStatus, "none">;
  note: string;
  requested_at?: string | null;
  decided_at?: string | null;
  decided_by: string;
};

export type AdminMessage = {
  message_id: string;
  name: string;
  email: string;
  topic: string;
  message: string;
  created_at: string;
  read_at?: string | null;
};

export type AdminAuditEntry = {
  entry_id: string;
  admin_email: string;
  action: string;
  target_user_id?: string | null;
  target_email: string;
  detail: string;
  created_at: string;
};
