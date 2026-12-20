export type AccountRole = "coordinator" | "shelter" | "volunteer";

export interface Account {
  name: string;
  email: string;
  role: AccountRole;
}

export interface Session {
  accessToken: string;
  idToken: string;
  refreshToken: string;
  expiresAt: number;
  account: Account;
}

export const COGNITO_REGION = "us-east-1";
export const COGNITO_CLIENT_ID =
  (import.meta.env.VITE_COGNITO_CLIENT_ID as string | undefined) || "1p98cq40co994ab5p7lp53ti3p";
export const COGNITO_USER_POOL_ID = "us-east-1_xwzni9nUp";

export const DEMO_PASSWORD = "DonazonDemo2026!";

export const DEMO_ACCOUNTS: Record<AccountRole, { email: string; name: string }> = {
  coordinator: { email: "coordinator@donazon.demo", name: "Demo Coordinator" },
  shelter: { email: "shelter@donazon.demo", name: "Demo Shelter" },
  volunteer: { email: "volunteer@donazon.demo", name: "Demo Volunteer" },
};

export const ROLE_NAMES: Record<AccountRole, string> = {
  coordinator: "Shelter",
  shelter: "Shelter",
  volunteer: "Volunteer",
};

const SESSION_KEY = "donazon-session";

export class CognitoError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const friendlyMessages: Record<string, string> = {
  UsernameExistsException: "An account with this email already exists. Sign in instead, or use another email.",
  UserNotFoundException: "No account was found for this email.",
  NotAuthorizedException: "The email or password is not correct.",
  UserNotConfirmedException: "This account has not been verified yet. Enter the verification code sent to your email.",
  CodeMismatchException: "That verification code is not correct. Check the code in your email and try again.",
  ExpiredCodeException: "That verification code has expired. Ask for a new code.",
  InvalidPasswordException:
    "Use at least 8 characters, with an uppercase letter, a lowercase letter, a number, and a symbol.",
  InvalidParameterException: "Check the details you entered and try again.",
  LimitExceededException: "Too many attempts. Wait a little and try again.",
  TooManyRequestsException: "Too many attempts. Wait a little and try again.",
  CodeDeliveryFailureException: "The verification code could not be emailed. Check the email address and try again.",
  PasswordResetRequiredException: "This password needs to be reset. Use Forgot password.",
};

async function cognito<T>(action: string, payload: Record<string, unknown>): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`https://cognito-idp.${COGNITO_REGION}.amazonaws.com/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": `AWSCognitoIdentityProviderService.${action}`,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new CognitoError("NetworkError", "Could not reach the sign-in service. Check your connection and try again.");
  }
  const text = await response.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }
  if (!response.ok) {
    const rawType = typeof data.__type === "string" ? data.__type : "UnknownError";
    const code = rawType.split("#").pop() || rawType;
    const message =
      friendlyMessages[code] ||
      (typeof data.message === "string" ? data.message : "Something went wrong. Try again.");
    throw new CognitoError(code, message);
  }
  return data as T;
}

function isRole(value: unknown): value is AccountRole {
  return value === "coordinator" || value === "shelter" || value === "volunteer";
}

function decodeJwt(token: string): Record<string, unknown> {
  const part = token.split(".")[1] || "";
  const base64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  const binary = atob(base64);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
}

function accountFromIdToken(idToken: string): Account {
  const claims = decodeJwt(idToken);
  const role = claims["custom:role"];
  if (!isRole(role)) {
    throw new CognitoError("MissingRole", "This account does not have a Donazon role.");
  }
  const email = typeof claims.email === "string" ? claims.email : "";
  return {
    email,
    name: typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : email,
    role,
  };
}

interface AuthResult {
  AuthenticationResult?: {
    AccessToken: string;
    IdToken: string;
    RefreshToken?: string;
    ExpiresIn: number;
  };
  ChallengeName?: string;
  UserConfirmed?: boolean;
  CodeDeliveryDetails?: { Destination?: string; DeliveryMedium?: string };
}

function sessionFrom(result: AuthResult, refreshToken?: string): Session {
  const auth = result.AuthenticationResult;
  if (!auth?.AccessToken || !auth.IdToken) {
    throw new CognitoError("NoTokens", "Sign-in did not finish. Try again.");
  }
  const refresh = auth.RefreshToken || refreshToken;
  if (!refresh) throw new CognitoError("NoTokens", "Sign-in did not finish. Try again.");
  return {
    accessToken: auth.AccessToken,
    idToken: auth.IdToken,
    refreshToken: refresh,
    expiresAt: Date.now() + auth.ExpiresIn * 1000,
    account: accountFromIdToken(auth.IdToken),
  };
}

export function saveSession(session: Session | null) {
  try {
    if (session) window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else window.localStorage.removeItem(SESSION_KEY);
  } catch {
    // The session still applies for this visit if storage is unavailable.
  }
}

export function loadSession(): Session | null {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw) as Session;
    if (!session.accessToken || !session.refreshToken || !session.idToken || !isRole(session.account?.role)) return null;
    return session;
  } catch {
    return null;
  }
}

export async function signUp(input: { name: string; email: string; password: string; role: AccountRole }) {
  const result = await cognito<AuthResult>("SignUp", {
    ClientId: COGNITO_CLIENT_ID,
    Username: input.email.trim().toLowerCase(),
    Password: input.password,
    UserAttributes: [
      { Name: "email", Value: input.email.trim().toLowerCase() },
      { Name: "name", Value: input.name.trim() },
      { Name: "custom:role", Value: input.role },
    ],
  });
  return {
    confirmed: Boolean(result.UserConfirmed),
    destination: result.CodeDeliveryDetails?.Destination || input.email.trim(),
  };
}

export async function confirmSignUp(email: string, code: string) {
  await cognito("ConfirmSignUp", {
    ClientId: COGNITO_CLIENT_ID,
    Username: email.trim().toLowerCase(),
    ConfirmationCode: code.trim(),
  });
}

export async function resendSignUpCode(email: string) {
  const result = await cognito<AuthResult>("ResendConfirmationCode", {
    ClientId: COGNITO_CLIENT_ID,
    Username: email.trim().toLowerCase(),
  });
  return result.CodeDeliveryDetails?.Destination || email.trim();
}

export async function signIn(email: string, password: string): Promise<Session> {
  const result = await cognito<AuthResult>("InitiateAuth", {
    ClientId: COGNITO_CLIENT_ID,
    AuthFlow: "USER_PASSWORD_AUTH",
    AuthParameters: {
      USERNAME: email.trim().toLowerCase(),
      PASSWORD: password,
    },
  });
  if (result.ChallengeName) {
    throw new CognitoError(result.ChallengeName, "This account needs another sign-in step. Use Forgot password.");
  }
  return sessionFrom(result);
}

export async function forgotPassword(email: string) {
  const result = await cognito<AuthResult>("ForgotPassword", {
    ClientId: COGNITO_CLIENT_ID,
    Username: email.trim().toLowerCase(),
  });
  return result.CodeDeliveryDetails?.Destination || email.trim();
}

export async function confirmForgotPassword(email: string, code: string, password: string) {
  await cognito("ConfirmForgotPassword", {
    ClientId: COGNITO_CLIENT_ID,
    Username: email.trim().toLowerCase(),
    ConfirmationCode: code.trim(),
    Password: password,
  });
}

let refreshPromise: Promise<Session | null> | null = null;

async function refreshSession(session: Session): Promise<Session | null> {
  try {
    const result = await cognito<AuthResult>("InitiateAuth", {
      ClientId: COGNITO_CLIENT_ID,
      AuthFlow: "REFRESH_TOKEN_AUTH",
      AuthParameters: { REFRESH_TOKEN: session.refreshToken },
    });
    const next = sessionFrom(result, session.refreshToken);
    saveSession(next);
    return next;
  } catch (error) {
    if (error instanceof CognitoError && error.code === "NetworkError") return session;
    saveSession(null);
    return null;
  }
}

export async function currentSession(): Promise<Session | null> {
  const session = loadSession();
  if (!session) return null;
  if (session.expiresAt - Date.now() > 60_000) return session;
  if (!refreshPromise) {
    refreshPromise = refreshSession(session).finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

export async function currentAccessToken(): Promise<string | null> {
  const session = await currentSession();
  return session?.accessToken ?? null;
}

export async function signOut() {
  const session = loadSession();
  saveSession(null);
  if (!session) return;
  try {
    await cognito("GlobalSignOut", { AccessToken: session.accessToken });
  } catch {
    // The local session is already cleared.
  }
}

export function passwordProblem(password: string): string | null {
  if (password.length < 8) return "Use at least 8 characters.";
  if (!/[A-Z]/.test(password)) return "Include an uppercase letter.";
  if (!/[a-z]/.test(password)) return "Include a lowercase letter.";
  if (!/[0-9]/.test(password)) return "Include a number.";
  if (!/[^A-Za-z0-9]/.test(password)) return "Include a symbol, such as ! or #.";
  return null;
}
