import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { ProductWordmark } from "../components/AppShell";

interface AuthPageProps {
  mode: "login" | "register";
}

export function AuthPage({ mode }: AuthPageProps) {
  const { user, loading, login, register } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from || "/updates";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!loading && user) {
    return <Navigate to={from} replace />;
  }

  const isRegister = mode === "register";

  const validate = (): boolean => {
    let ok = true;
    const trimmed = email.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setEmailError("Enter a valid email address.");
      ok = false;
    } else {
      setEmailError(null);
    }

    if (isRegister && password.length < 10) {
      setPasswordError("Password must be at least 10 characters.");
      ok = false;
    } else if (!password) {
      setPasswordError("Enter your password.");
      ok = false;
    } else {
      setPasswordError(null);
    }

    return ok;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!validate()) return;

    setSubmitting(true);
    try {
      if (isRegister) {
        await register(email, password);
      } else {
        await login(email, password);
      }
      navigate(from, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setFormError(err.message);
      } else {
        setFormError(
          isRegister
            ? "Could not create your account right now. Please try again."
            : "Could not sign in right now. Please try again."
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#F6F7F9] px-5 py-12">
      <div className="w-full max-w-[380px]">
        <div className="mb-7 flex justify-center">
          <ProductWordmark />
        </div>

        <div className="rounded-2xl border border-[#E6E8EC] bg-white p-7">
          <h1 className="text-[24px] font-bold leading-[1.25] tracking-[-0.025em] text-[#111318]">
            {isRegister ? "Create account" : "Sign in"}
          </h1>
          <p className="mt-1.5 text-[14.5px] leading-[1.55] text-[#525866]">
            Watch any webpage and hear only when it matters.
          </p>

          <form onSubmit={handleSubmit} noValidate className="mt-6">
            {formError && (
              <div
                role="alert"
                className="mb-4 rounded-xl bg-[#FEF5F5] px-3.5 py-2.5 text-[13px] font-medium text-[#B42318]"
              >
                {formError}
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label htmlFor="auth-email" className="mb-1.5 block type-label">
                  Email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  autoComplete="email"
                  autoFocus
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (emailError) setEmailError(null);
                  }}
                  placeholder="you@example.com"
                  aria-invalid={Boolean(emailError)}
                  className="field-input"
                />
                {emailError && (
                  <p className="mt-1.5 text-[12.5px] font-medium text-[#B42318]">
                    {emailError}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="auth-password" className="mb-1.5 block type-label">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete={isRegister ? "new-password" : "current-password"}
                    required
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (passwordError) setPasswordError(null);
                    }}
                    placeholder={isRegister ? "At least 10 characters" : "Enter your password"}
                    aria-invalid={Boolean(passwordError)}
                    className="field-input pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute top-1/2 right-2 -translate-y-1/2 rounded-full p-1.5 text-[#717A8C] transition-colors hover:bg-[#EFF1F5] hover:text-[#111318]"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" strokeWidth={1.9} />
                    ) : (
                      <Eye className="h-4 w-4" strokeWidth={1.9} />
                    )}
                  </button>
                </div>
                {passwordError ? (
                  <p className="mt-1.5 text-[12.5px] font-medium text-[#B42318]">
                    {passwordError}
                  </p>
                ) : isRegister ? (
                  <p className="mt-1.5 text-[12px] text-[#717A8C]">
                    Use at least 10 characters.
                  </p>
                ) : null}
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="btn-primary mt-6 w-full py-2.5 text-[14px]"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2.2} />}
              <span>{isRegister ? "Create account" : "Sign in"}</span>
            </button>
          </form>
        </div>

        <p className="mt-5 text-center text-[13.5px] text-[#525866]">
          {isRegister ? (
            <>
              Already have an account?{" "}
              <Link to="/login" className="font-semibold text-[#0055FF] hover:underline">
                Sign in
              </Link>
            </>
          ) : (
            <>
              New here?{" "}
              <Link to="/register" className="font-semibold text-[#0055FF] hover:underline">
                Create an account
              </Link>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
