export type AccountRole = "coordinator" | "shelter" | "volunteer";

export interface Account {
  sub: string;
  username: string;
  email: string;
  name: string;
  role: AccountRole;
}

export class AuthError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

const roleNames: Record<AccountRole, string> = {
  coordinator: "coordinator",
  shelter: "shelter",
  volunteer: "volunteer",
};

function region() {
  return process.env.COGNITO_REGION || process.env.AWS_REGION || "us-east-1";
}

export function bearerToken(headers: Record<string, string | undefined> | undefined): string | null {
  if (!headers) return null;
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === "authorization");
  const value = entry?.[1];
  if (!value) return null;
  const match = value.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function isAccountRole(value: unknown): value is AccountRole {
  return value === "coordinator" || value === "shelter" || value === "volunteer";
}

export async function accountFromToken(token: string): Promise<Account> {
  let response: Response;
  try {
    response = await fetch(`https://cognito-idp.${region()}.amazonaws.com/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": "AWSCognitoIdentityProviderService.GetUser",
      },
      body: JSON.stringify({ AccessToken: token }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new AuthError(503, "Could not check your sign-in. Try again in a moment.");
  }

  if (!response.ok) {
    throw new AuthError(401, "Your sign-in has expired or is not valid. Sign in again.");
  }

  const data = (await response.json()) as {
    Username?: string;
    UserAttributes?: Array<{ Name?: string; Value?: string }>;
  };
  const attributes = new Map((data.UserAttributes ?? []).map((item) => [item.Name ?? "", item.Value ?? ""]));
  const role = attributes.get("custom:role");
  if (!isAccountRole(role)) {
    throw new AuthError(403, "This account does not have a Donazon role.");
  }
  const email = attributes.get("email") || data.Username || "";
  return {
    sub: attributes.get("sub") || data.Username || email,
    username: data.Username || email,
    email,
    name: (attributes.get("name") || email).trim(),
    role,
  };
}

export async function requireAccount(
  headers: Record<string, string | undefined> | undefined,
  allowed: AccountRole[],
): Promise<Account> {
  const token = bearerToken(headers);
  if (!token) {
    throw new AuthError(401, "Sign in to continue.");
  }
  const account = await accountFromToken(token);
  if (!allowed.includes(account.role)) {
    const allowedText = allowed.map((role) => roleNames[role]).join(" or ");
    throw new AuthError(
      403,
      `This action is only available to a signed-in ${allowedText}. Your account is a ${account.role} account.`,
    );
  }
  return account;
}

export function roleList(roles: AccountRole[]) {
  return roles;
}
