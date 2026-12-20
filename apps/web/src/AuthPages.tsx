import { useState, type FormEvent, type ReactNode } from "react";
import {
  CognitoError,
  DEMO_ACCOUNTS,
  DEMO_PASSWORD,
  ROLE_NAMES,
  confirmForgotPassword,
  confirmSignUp,
  forgotPassword,
  passwordProblem,
  resendSignUpCode,
  signIn,
  signOut,
  signUp,
  type AccountRole,
  type Session,
} from "./auth";
import { Spinner } from "./feedback";
import { HandHeartIcon, HeartIcon, HomeHeartIcon, LockIcon, PeopleStarIcon } from "./icons";

type Mode = "signin" | "signup" | "verify" | "forgot" | "reset";

const roleCopy: Record<AccountRole, { icon: typeof HeartIcon; purpose: string; demo: string }> = {
  coordinator: {
    icon: PeopleStarIcon,
    purpose:
      "Coordinators record donated items at collection points, post and update shelter needs, see delivery drop codes, confirm pickups and returns, and follow shelter activity.",
    demo: "coordinator",
  },
  shelter: {
    icon: HomeHeartIcon,
    purpose:
      "Shelters record donated items at collection points, post and update shelter needs, see delivery drop codes, confirm pickups and returns, and follow shelter activity.",
    demo: "shelter",
  },
  volunteer: {
    icon: HandHeartIcon,
    purpose:
      "Volunteers claim suggested runs, pick up donated items, update the trip, and confirm delivery with the shelter’s delivery code.",
    demo: "volunteer",
  },
};

function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <label className="auth-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function AuthPage({
  initialRole,
  onSignedIn,
  onBack,
  onBoard,
}: {
  initialRole: AccountRole;
  onSignedIn: (session: Session) => void;
  onBack: () => void;
  onBoard: () => void;
}) {
  const [mode, setMode] = useState<Mode>("signin");
  const [role, setRole] = useState<AccountRole>(initialRole === "coordinator" ? "shelter" : initialRole);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [destination, setDestination] = useState("");
  const [verifyNext, setVerifyNext] = useState<"signup" | "signin">("signup");

  const Icon = roleCopy[role].icon;
  const demo = DEMO_ACCOUNTS[role];

  function changeMode(next: Mode) {
    setMode(next);
    setError(null);
    setNotice(null);
    setCode("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    if ((mode === "signup" || mode === "reset") && password !== confirmPassword) {
      setError("The passwords do not match.");
      return;
    }
    if (mode === "signup" || mode === "reset") {
      const problem = passwordProblem(password);
      if (problem) {
        setError(`Password: ${problem}`);
        return;
      }
    }
    if (mode === "signup" && !name.trim()) {
      setError("Enter your name.");
      return;
    }

    setBusy(true);
    try {
      if (mode === "signin") {
        let session: Session;
        try {
          session = await signIn(email, password);
        } catch (err) {
          if (err instanceof CognitoError && err.code === "UserNotConfirmedException") {
            setVerifyNext("signin");
            setDestination(email.trim());
            setMode("verify");
            setNotice("This account still needs its email verification code. We can send a new code.");
            try {
              setDestination(await resendSignUpCode(email));
            } catch {
              // The verification screen still allows resending.
            }
            return;
          }
          throw err;
        }
        const sameRole =
          session.account.role === role ||
          ((role === "coordinator" || role === "shelter") &&
            (session.account.role === "coordinator" || session.account.role === "shelter"));
        if (!sameRole) {
          await signOut();
          setError(
            `This account is a ${ROLE_NAMES[session.account.role]} account. Use the ${ROLE_NAMES[session.account.role]} sign-in page, or create a ${ROLE_NAMES[role]} account with a different email.`,
          );
          return;
        }
        onSignedIn(session);
        return;
      }

      if (mode === "signup") {
        const result = await signUp({ name, email, password, role });
        if (result.confirmed) {
          setMode("signin");
          setNotice("Your account is ready. Sign in with your email and password.");
          return;
        }
        setDestination(result.destination);
        setVerifyNext("signup");
        setMode("verify");
        setNotice(`We emailed an account verification code to ${result.destination}.`);
        return;
      }

      if (mode === "verify") {
        await confirmSignUp(email, code);
        setPassword("");
        setMode("signin");
        setNotice(`Your ${ROLE_NAMES[role].toLowerCase()} account is verified. Sign in to open your desk.`);
        return;
      }

      if (mode === "forgot") {
        const sentTo = await forgotPassword(email);
        setDestination(sentTo);
        setPassword("");
        setConfirmPassword("");
        setMode("reset");
        setNotice(`We emailed a password reset code to ${sentTo}.`);
        return;
      }

      if (mode === "reset") {
        await confirmForgotPassword(email, code, password);
        setPassword("");
        setConfirmPassword("");
        setMode("signin");
        setNotice("Your password was changed. Sign in with your new password.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setBusy(true);
    setError(null);
    try {
      if (mode === "reset") {
        setDestination(await forgotPassword(email));
        setNotice("We emailed a new password reset code.");
      } else {
        setDestination(await resendSignUpCode(email));
        setNotice(`We emailed a new account verification code to ${destination || email}.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send a new code.");
    } finally {
      setBusy(false);
    }
  }

  function useDemo() {
    setEmail(demo.email);
    setPassword(DEMO_PASSWORD);
    setError(null);
    setNotice("The demo account details are filled in. Select Sign in.");
  }

  const titles: Record<Mode, string> = {
    signin: `Sign in as ${ROLE_NAMES[role]}`,
    signup: `Create a ${ROLE_NAMES[role]} account`,
    verify: "Verify your email",
    forgot: "Reset your password",
    reset: "Choose a new password",
  };

  return (
    <div className="auth-page page-enter">
      <header className="welcome-header">
        <button type="button" className="auth-logo-button" onClick={onBack} aria-label="Donazon, return to the welcome page">
          <img className="welcome-logo" src="/donazon-logo.png" alt="Donazon, Kindness, delivered." />
        </button>
        <p className="welcome-header-note">
          <HeartIcon size={18} />
          <span>Kindness, delivered.</span>
        </p>
      </header>

      <main className="auth-main">
        <section className={`auth-card auth-${role}`} aria-labelledby="auth-title">
          <div className="auth-role-heading">
            <span className="role-icon">
              <Icon size={30} />
            </span>
            <div>
              <p className="eyebrow-label">{ROLE_NAMES[role]} account</p>
              <h1 id="auth-title">{titles[mode]}</h1>
            </div>
          </div>
          <p className="auth-purpose">{roleCopy[role].purpose}</p>

          {(mode === "signin" || mode === "signup") && (
            <div className="auth-tabs" role="tablist" aria-label="Sign in or sign up">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "signin"}
                className={mode === "signin" ? "active" : ""}
                onClick={() => changeMode("signin")}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "signup"}
                className={mode === "signup" ? "active" : ""}
                onClick={() => changeMode("signup")}
              >
                Sign up
              </button>
            </div>
          )}

          <form className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
            {mode === "signup" && (
              <>
                <Field label="Role">
                  <select
                    value={role}
                    onChange={(event) => setRole(event.target.value as AccountRole)}
                    aria-label="Role"
                  >
                    <option value="shelter">Shelter</option>
                    <option value="volunteer">Volunteer</option>
                  </select>
                </Field>
                <Field label="Name">
                  <input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    autoComplete="name"
                    maxLength={60}
                    required
                  />
                </Field>
              </>
            )}

            {mode !== "verify" && mode !== "reset" && (
              <Field label="Email">
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  required
                />
              </Field>
            )}

            {(mode === "verify" || mode === "reset") && (
              <p className="auth-destination">
                <LockIcon size={16} />
                <span>
                  {mode === "verify" ? "Account verification code" : "Password reset code"} sent to{" "}
                  <strong>{destination || email}</strong>
                </span>
              </p>
            )}

            {(mode === "verify" || mode === "reset") && (
              <Field
                label={mode === "verify" ? "Account verification code" : "Password reset code"}
                hint="Enter the 6-digit code from your email."
              >
                <input
                  className="auth-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]*"
                  maxLength={6}
                  value={code}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                  required
                />
              </Field>
            )}

            {(mode === "signin" || mode === "signup" || mode === "reset") && (
              <Field
                label={mode === "reset" ? "New password" : "Password"}
                hint={
                  mode === "signup" || mode === "reset"
                    ? "At least 8 characters, with an uppercase letter, a lowercase letter, a number, and a symbol."
                    : undefined
                }
              >
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete={mode === "signin" ? "current-password" : "new-password"}
                  required
                />
              </Field>
            )}

            {(mode === "signup" || mode === "reset") && (
              <Field label="Confirm password">
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  autoComplete="new-password"
                  required
                />
              </Field>
            )}

            {notice && (
              <p className="auth-notice" role="status">
                {notice}
              </p>
            )}
            {error && (
              <p className="auth-error" role="alert">
                {error}
              </p>
            )}

            <button type="submit" className="auth-submit" disabled={busy}>
              {busy && <Spinner />}
              {mode === "signin" && "Sign in"}
              {mode === "signup" && "Create account and email me a code"}
              {mode === "verify" && "Verify account"}
              {mode === "forgot" && "Email me a reset code"}
              {mode === "reset" && "Save new password"}
            </button>
          </form>

          <div className="auth-links">
            {mode === "signin" && (
              <>
                <button type="button" className="text-button" onClick={() => changeMode("forgot")}>
                  Forgot password?
                </button>
                <button type="button" className="text-button" onClick={() => changeMode("signup")}>
                  New here? Create a {ROLE_NAMES[role].toLowerCase()} account
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    setVerifyNext("signin");
                    setDestination(email.trim());
                    changeMode("verify");
                  }}
                  disabled={!email.trim()}
                  title={email.trim() ? undefined : "Enter your email first"}
                >
                  Enter a verification code
                </button>
              </>
            )}
            {mode === "signup" && (
              <button type="button" className="text-button" onClick={() => changeMode("signin")}>
                Already have an account? Sign in
              </button>
            )}
            {(mode === "verify" || mode === "reset") && (
              <>
                <button type="button" className="text-button" onClick={() => void resend()} disabled={busy || !email.trim()}>
                  Resend code
                </button>
                <button type="button" className="text-button" onClick={() => changeMode("signin")}>
                  Back to sign in
                </button>
              </>
            )}
            {mode === "forgot" && (
              <button type="button" className="text-button" onClick={() => changeMode("signin")}>
                Back to sign in
              </button>
            )}
            {mode === "verify" && verifyNext === "signup" && null}
          </div>

          {mode === "signin" && (
            <div className="auth-demo">
              <strong>Demo {ROLE_NAMES[role].toLowerCase()} account</strong>
              <p>
                Email: <code>{demo.email}</code>
                <br />
                Password: <code>{DEMO_PASSWORD}</code>
              </p>
              <button type="button" className="secondary" onClick={useDemo}>
                Use demo account
              </button>
            </div>
          )}

          <div className="auth-footer-links">
            <button type="button" className="text-button" onClick={onBack}>
              Back to roles
            </button>
            <button type="button" className="text-button" onClick={onBoard}>
              View the shared board without signing in
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
