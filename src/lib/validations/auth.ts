import * as z from "zod";
import { isValidPhoneNumber } from "libphonenumber-js";

export function isBlankPhone(val?: string | null) {
    return /^(\+\d{0,4})?$/.test((val || "").trim());
}

export const loginSchema = z.object({
    email: z.string().email("Please enter a valid email address"),
    password: z.string().min(1, "Password is required"),
});

export const signupSchema = z.object({
    fullName: z.string().min(2, "Full name must be at least 2 characters"),
    email: z.string().email("Please enter a valid email address"),
    companyName: z.string().optional(),
    // Optional (App Store guideline 5.1.1(v)). A blank field, or only a country
    // code such as "+234", means no number; anything else must be valid.
    phoneNumber: z
        .string()
        .optional()
        .refine((val) => isBlankPhone(val) || isValidPhoneNumber(val!.trim()), {
            message: "Please enter a valid phone number with country code",
        }),
    password: z
        .string()
        .min(8, "Password must be at least 8 characters")
        .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
        .regex(/[a-z]/, "Password must contain at least one lowercase letter")
        .regex(/[0-9]/, "Password must contain at least one number")
        .regex(/[^A-Za-z0-9]/, "Password must contain at least one special character"),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type SignupInput = z.infer<typeof signupSchema>;
