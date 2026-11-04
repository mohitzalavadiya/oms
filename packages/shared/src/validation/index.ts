import * as Yup from "yup";
import { PASSWORD_REGEX } from "../constants";

export const passwordValidation = Yup.string()
  .required("Password is required")
  .min(PASSWORD_REGEX.MIN_LENGTH, `Password must be at least ${PASSWORD_REGEX.MIN_LENGTH} characters`)
  .matches(PASSWORD_REGEX.HAS_UPPERCASE, "Password must include at least one uppercase letter (A-Z)")
  .matches(PASSWORD_REGEX.HAS_LOWERCASE, "Password must include at least one lowercase letter (a-z)")
  .matches(PASSWORD_REGEX.HAS_NUMBER, "Password must include at least one numeric digit (0-9)")
  .matches(PASSWORD_REGEX.HAS_SPECIAL, "Password must include at least one special character");

export const mobileValidation = Yup.string()
  .required("Mobile number is required")
  .matches(/^[6-9]\d{9}$/, "Please enter a valid 10-digit Indian mobile number");

export const gstinValidation = Yup.string()
  .matches(
    /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/,
    "Invalid GSTIN format (e.g., 24AAACA1234A1Z5)"
  );

export const pincodeValidation = Yup.string()
  .matches(/^[1-9][0-9]{5}$/, "Pincode must be a 6-digit numeric code");

export const registrationSchema = Yup.object().shape({
  fullName: Yup.string()
    .trim()
    .required("Full name is required")
    .min(2, "Full name must be at least 2 characters")
    .max(100, "Full name must be at most 100 characters"),
  businessName: Yup.string()
    .trim()
    .required("Business name is required")
    .min(2, "Business name must be at least 2 characters")
    .max(120, "Business name must be at most 120 characters"),
  email: Yup.string()
    .trim()
    .lowercase()
    .required("Email address is required")
    .email("Please enter a valid email address"),
  mobileNumber: mobileValidation,
  password: passwordValidation,
  confirmPassword: Yup.string()
    .required("Please confirm your password")
    .oneOf([Yup.ref("password")], "Passwords do not match"),
  legalName: Yup.string().trim().max(150, "Legal name must be at most 150 characters").optional(),
  address: Yup.string().trim().max(250, "Address must be at most 250 characters").optional(),
  city: Yup.string().trim().max(60, "City must be at most 60 characters").optional(),
  pincode: Yup.string()
    .test("pincode-format", "Pincode must be 6 digits", (val) => !val || /^[1-9][0-9]{5}$/.test(val))
    .optional(),
  state: Yup.string().trim().optional(),
  gstin: Yup.string()
    .test("gstin-format", "Invalid GSTIN format", (val) =>
      !val || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(val)
    )
    .optional(),
});

export const loginSchema = Yup.object().shape({
  email: Yup.string()
    .trim()
    .lowercase()
    .required("Email address is required")
    .email("Please enter a valid email address"),
  password: Yup.string().required("Password is required"),
});

export const forgotPasswordSchema = Yup.object().shape({
  email: Yup.string()
    .trim()
    .lowercase()
    .required("Email address is required")
    .email("Please enter a valid email address"),
});

export const resetPasswordSchema = Yup.object().shape({
  password: passwordValidation,
  confirmPassword: Yup.string()
    .required("Please confirm your password")
    .oneOf([Yup.ref("password")], "Passwords do not match"),
});

export const updateAccountProfileSchema = Yup.object().shape({
  fullName: Yup.string()
    .trim()
    .required("Full name is required")
    .min(2, "Full name must be at least 2 characters")
    .max(100, "Full name must be at most 100 characters"),
  mobileNumber: Yup.string()
    .test("mobile-format", "Please enter a valid 10-digit mobile number", (val) =>
      !val || /^[6-9]\d{9}$/.test(val)
    )
    .optional(),
});

export const updateBusinessProfileSchema = Yup.object().shape({
  name: Yup.string()
    .trim()
    .required("Business name is required")
    .min(2, "Business name must be at least 2 characters")
    .max(120, "Business name must be at most 120 characters"),
  legalName: Yup.string().trim().max(150, "Legal name must be at most 150 characters").optional(),
  email: Yup.string().trim().lowercase().email("Invalid contact email").optional(),
  phone: Yup.string()
    .test("phone-format", "Invalid phone number", (val) => !val || /^[6-9]\d{9}$/.test(val))
    .optional(),
  address: Yup.string().trim().max(250, "Address must be at most 250 characters").optional(),
  city: Yup.string().trim().max(60, "City must be at most 60 characters").optional(),
  pincode: Yup.string()
    .test("pincode-format", "Pincode must be 6 digits", (val) => !val || /^[1-9][0-9]{5}$/.test(val))
    .optional(),
  state: Yup.string().trim().optional(),
  gstin: Yup.string()
    .test("gstin-format", "Invalid GSTIN format", (val) =>
      !val || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(val)
    )
    .optional(),
  timezone: Yup.string().optional(),
  currency: Yup.string().optional(),
  dateFormat: Yup.string().optional(),
});

export const changePasswordSchema = Yup.object().shape({
  currentPassword: Yup.string().optional(),
  newPassword: passwordValidation,
  confirmPassword: Yup.string()
    .required("Please confirm your new password")
    .oneOf([Yup.ref("newPassword")], "Passwords do not match"),
});
