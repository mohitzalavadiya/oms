export const PASSWORD_REGEX = {
  MIN_LENGTH: 8,
  HAS_UPPERCASE: /[A-Z]/,
  HAS_LOWERCASE: /[a-z]/,
  HAS_NUMBER: /[0-9]/,
  HAS_SPECIAL: /[^A-Za-z0-9]/,
};

export const PASSWORD_REQUIREMENTS = [
  "At least 8 characters long",
  "At least one uppercase letter (A-Z)",
  "At least one lowercase letter (a-z)",
  "At least one numeric digit (0-9)",
  "At least one special character (!@#$%^&*...)",
];

export const WORKSPACE_DEFAULTS = {
  CURRENCY: "INR",
  TIMEZONE: "Asia/Kolkata",
  DATE_FORMAT: "DD/MM/YYYY",
};

export const INDIAN_STATES = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Delhi",
  "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Jammu and Kashmir",
  "Ladakh",
  "Puducherry",
];

export const AUDIT_ACTIONS = {
  USER_REGISTERED: "USER_REGISTERED",
  WORKSPACE_CREATED: "WORKSPACE_CREATED",
  USER_LOGGED_IN: "USER_LOGGED_IN",
  USER_LOGGED_OUT: "USER_LOGGED_OUT",
  ACCOUNT_UPDATED: "ACCOUNT_UPDATED",
  BUSINESS_PROFILE_UPDATED: "BUSINESS_PROFILE_UPDATED",
  PASSWORD_RESET_REQUESTED: "PASSWORD_RESET_REQUESTED",
  PASSWORD_RESET_COMPLETED: "PASSWORD_RESET_COMPLETED",
  PASSWORD_CHANGED: "PASSWORD_CHANGED",
  PLATFORM_ADMIN_PROVISIONED: "PLATFORM_ADMIN_PROVISIONED",
  SESSION_REVOKED_ALL: "SESSION_REVOKED_ALL",
} as const;
