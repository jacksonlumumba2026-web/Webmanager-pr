import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase.ts';
import {
  ApiError,
  apiRequest,
  clearApiCache,
  isNetworkError,
  setActiveWorkspaceId,
  setApiCacheScope,
  setApiTokenProvider,
} from '../services/api.ts';
import type {
  ClientRecord,
  Organization,
  OrganizationMembership,
  PublicBrand,
  UserProfile,
  WorkspaceSummary,
} from '../types/index.ts';

interface AuthMeResponse {
  profile: UserProfile;
  organization: Organization;
  membership: OrganizationMembership;
  clientRecord: ClientRecord | null;
  workspaces?: WorkspaceSummary[];
}

interface AuthContextValue {
  loading: boolean;
  authenticated: boolean;
  profile: UserProfile | null;
  organization: Organization | null;
  membership: OrganizationMembership | null;
  clientRecord: ClientRecord | null;
  workspaces: WorkspaceSummary[];
  brand: PublicBrand;
  isPlatformAdmin: boolean;
  isAdminOrStaff: boolean;
  isAdmin: boolean;
  isClient: boolean;
  loginWithGoogle: () => Promise<void>;
  loginWithPassword: (
    email: string,
    password: string
  ) => Promise<{ requiresTwoFactor: boolean; challengeToken?: string }>;
  verifyTwoFactorLogin: (challengeToken: string, code: string) => Promise<void>;
  registerAgency: (params: {
    fullName: string;
    email: string;
    password: string;
    organizationName: string;
    country?: string;
    currency?: string;
    timezone?: string;
  }) => Promise<void>;
  acceptInvite: (params: { token: string; fullName: string; password: string }) => Promise<void>;
  switchWorkspace: (organizationId: string) => Promise<void>;
  createWorkspace: (params: {
    name: string;
    country?: string;
    currency?: string;
    timezone?: string;
    supportEmail?: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
  refreshMe: () => Promise<void>;
  refreshBrand: () => Promise<void>;
  getAuthToken: () => Promise<string | null>;
}

const DEFAULT_BRAND: PublicBrand = {
  name: 'WebManager Pro',
  primaryColor: '#0F172A',
  accentColor: '#1D4ED8',
  brandLogoUrl: null,
  supportEmail: null,
};

const LEGACY_SESSION_TOKEN_KEY = 'wmp_session_token_v1';
const AUTH_ME_CACHE_KEY = 'wmp_auth_me_v1';
const BRAND_CACHE_KEY = 'wmp_brand_v1';

function scrubLegacyStoredToken() {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LEGACY_SESSION_TOKEN_KEY);
  } catch {
    // Ignore storage errors
  }
}

function readCachedMe(identityHint: string): AuthMeResponse | null {
  if (typeof window === 'undefined' || !identityHint) return null;
  try {
    const raw = window.localStorage.getItem(AUTH_ME_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { hint?: string; data?: AuthMeResponse };
    if (parsed.hint === identityHint && parsed.data?.profile?.id) {
      return parsed.data;
    }
  } catch {
    // Ignore parse errors
  }
  return null;
}

function writeCachedMe(identityHint: string, data: AuthMeResponse | null) {
  if (typeof window === 'undefined') return;
  try {
    if (!data || !identityHint) {
      window.localStorage.removeItem(AUTH_ME_CACHE_KEY);
    } else {
      window.localStorage.setItem(AUTH_ME_CACHE_KEY, JSON.stringify({ hint: identityHint, data }));
    }
  } catch {
    // Ignore storage errors
  }
}

function readCachedBrand(): PublicBrand {
  if (typeof window === 'undefined') return DEFAULT_BRAND;
  try {
    const raw = window.localStorage.getItem(BRAND_CACHE_KEY);
    if (!raw) return DEFAULT_BRAND;
    return { ...DEFAULT_BRAND, ...(JSON.parse(raw) as Partial<PublicBrand>) };
  } catch {
    return DEFAULT_BRAND;
  }
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  scrubLegacyStoredToken();
  const initialCachedMe = readCachedMe('cookie');

  const [loading, setLoading] = useState(!initialCachedMe);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const customTokenRef = useRef<string | null>(null);

  const [profile, setProfile] = useState<UserProfile | null>(initialCachedMe?.profile ?? null);
  const [organization, setOrganization] = useState<Organization | null>(
    initialCachedMe?.organization ?? null
  );
  const [membership, setMembership] = useState<OrganizationMembership | null>(
    initialCachedMe?.membership ?? null
  );
  const [clientRecord, setClientRecord] = useState<ClientRecord | null>(
    initialCachedMe?.clientRecord ?? null
  );
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>(
    initialCachedMe?.workspaces ?? []
  );
  const [brand, setBrand] = useState<PublicBrand>(() => readCachedBrand());

  if (initialCachedMe?.profile?.id) {
    setApiCacheScope(initialCachedMe.profile.id);
    if (initialCachedMe.organization?.id) {
      setActiveWorkspaceId(initialCachedMe.organization.id);
    }
  }

  const getAuthToken = useCallback(async (): Promise<string | null> => {
    if (customTokenRef.current) {
      return customTokenRef.current;
    }
    if (auth.currentUser) {
      try {
        return await auth.currentUser.getIdToken();
      } catch {
        return null;
      }
    }
    return null;
  }, []);

  useEffect(() => {
    setApiTokenProvider(getAuthToken);
  }, [getAuthToken]);

  const applyMe = useCallback((me: AuthMeResponse, hint: string) => {
    setProfile(me.profile);
    setOrganization(me.organization);
    setMembership(me.membership);
    setClientRecord(me.clientRecord);
    setWorkspaces(me.workspaces ?? []);
    setApiCacheScope(me.profile.id);
    setActiveWorkspaceId(me.organization.id);
    writeCachedMe(hint, me);
    const nextBrand: PublicBrand = {
      name: me.organization.name,
      primaryColor: me.organization.primaryColor,
      accentColor: me.organization.accentColor,
      brandLogoUrl: me.organization.brandLogoUrl,
      supportEmail: me.organization.supportEmail,
    };
    setBrand(nextBrand);
    try {
      window.localStorage.setItem(BRAND_CACHE_KEY, JSON.stringify(nextBrand));
    } catch {
      // Ignore storage errors
    }
  }, []);

  const clearAuthState = useCallback(() => {
    customTokenRef.current = null;
    scrubLegacyStoredToken();
    writeCachedMe('', null);
    setApiCacheScope(null);
    setActiveWorkspaceId(null);
    clearApiCache();
    setProfile(null);
    setOrganization(null);
    setMembership(null);
    setClientRecord(null);
    setWorkspaces([]);
  }, []);

  const refreshBrand = useCallback(async () => {
    try {
      const data = await apiRequest<PublicBrand>('/api/public/brand');
      setBrand(data);
      try {
        window.localStorage.setItem(BRAND_CACHE_KEY, JSON.stringify(data));
      } catch {
        // Ignore storage errors
      }
    } catch {
      // Keep cached/default brand on transient error
    }
  }, []);

  const refreshMe = useCallback(async () => {
    const fbUid = auth.currentUser?.uid;
    const hint = fbUid ? `fb:${fbUid}` : 'cookie';
    const token = await getAuthToken();

    if (!token && typeof navigator !== 'undefined' && !navigator.onLine) {
      const cached = readCachedMe(hint);
      if (cached) {
        applyMe(cached, hint);
        return;
      }
      setProfile(null);
      setOrganization(null);
      setMembership(null);
      setClientRecord(null);
      setWorkspaces([]);
      return;
    }

    try {
      const me = await apiRequest<AuthMeResponse>('/api/auth/me', { skipCacheFallback: true });
      applyMe(me, hint);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        const payload = err.payload as { workspaceSuspended?: boolean } | undefined;
        if (!payload?.workspaceSuspended) {
          clearAuthState();
        }
        throw err;
      }
      if (isNetworkError(err)) {
        const cached = readCachedMe(hint);
        if (cached) {
          applyMe(cached, hint);
          return;
        }
      }
      throw err;
    }
  }, [applyMe, clearAuthState, getAuthToken]);

  useEffect(() => {
    refreshBrand();
    let settled = false;
    const failsafeTimer = window.setTimeout(async () => {
      if (settled) return;
      try {
        await refreshMe();
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          clearAuthState();
        }
      } finally {
        if (!settled) {
          setLoading(false);
        }
      }
    }, 3000);

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      settled = true;
      window.clearTimeout(failsafeTimer);
      setFirebaseUser(user);
      if (user) {
        customTokenRef.current = null;
        const fbHint = `fb:${user.uid}`;
        const cached = readCachedMe(fbHint);
        if (cached) {
          applyMe(cached, fbHint);
          setLoading(false);
        }
        try {
          await refreshMe();
        } catch (err) {
          console.error('Failed to sync authenticated profile:', err);
          if (!(isNetworkError(err) && cached)) {
            setProfile(null);
          }
        }
      } else {
        const cachedCookieMe = readCachedMe('cookie');
        if (cachedCookieMe) {
          applyMe(cachedCookieMe, 'cookie');
          setLoading(false);
        }
        try {
          await refreshMe();
        } catch (err) {
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            clearAuthState();
          } else if (!(isNetworkError(err) && cachedCookieMe)) {
            setProfile(null);
            setOrganization(null);
            setMembership(null);
            setClientRecord(null);
            setWorkspaces([]);
          }
        }
      }
      setLoading(false);
    });
    return () => {
      settled = true;
      window.clearTimeout(failsafeTimer);
      unsubscribe();
    };
  }, [applyMe, clearAuthState, refreshBrand, refreshMe]);

  const loginWithGoogle = async () => {
    customTokenRef.current = null;
    await signInWithPopup(auth, googleAuthProvider);
    await refreshMe();
  };

  const loginWithPassword = async (
    email: string,
    password: string
  ): Promise<{ requiresTwoFactor: boolean; challengeToken?: string }> => {
    if (auth.currentUser) {
      await signOut(auth);
    }
    const res = await apiRequest<{
      token?: string;
      requiresTwoFactor?: boolean;
      challengeToken?: string;
    }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    if (res.requiresTwoFactor && res.challengeToken) {
      return { requiresTwoFactor: true, challengeToken: res.challengeToken };
    }
    if (!res.token) {
      throw new Error('Authentication token missing from server response.');
    }
    customTokenRef.current = res.token;
    await refreshMe();
    return { requiresTwoFactor: false };
  };

  const verifyTwoFactorLogin = async (challengeToken: string, code: string) => {
    const res = await apiRequest<{ token: string }>('/api/auth/2fa/verify-login', {
      method: 'POST',
      body: JSON.stringify({ challengeToken, code }),
    });
    customTokenRef.current = res.token;
    await refreshMe();
  };

  const registerAgency = async (params: {
    fullName: string;
    email: string;
    password: string;
    organizationName: string;
    country?: string;
    currency?: string;
    timezone?: string;
  }) => {
    if (auth.currentUser) {
      await signOut(auth);
    }
    const res = await apiRequest<{ token: string }>('/api/auth/register-agency', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    customTokenRef.current = res.token;
    await refreshMe();
  };

  const acceptInvite = async (params: { token: string; fullName: string; password: string }) => {
    if (auth.currentUser) {
      await signOut(auth);
    }
    const res = await apiRequest<{ token: string }>('/api/auth/accept-invite', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    customTokenRef.current = res.token;
    await refreshMe();
  };

  const switchWorkspace = async (organizationId: string) => {
    await apiRequest('/api/workspaces/switch', {
      method: 'POST',
      body: JSON.stringify({ organizationId }),
    });
    setActiveWorkspaceId(organizationId);
    clearApiCache();
    await refreshMe();
  };

  const createWorkspace = async (params: {
    name: string;
    country?: string;
    currency?: string;
    timezone?: string;
    supportEmail?: string;
  }) => {
    const res = await apiRequest<{ organization: Organization }>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    setActiveWorkspaceId(res.organization.id);
    clearApiCache();
    await refreshMe();
  };

  const logout = async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    clearAuthState();
    if (firebaseUser || auth.currentUser) {
      await signOut(auth);
    }
  };

  const role = membership?.role;
  const isPlatformAdmin = Boolean(profile?.isPlatformAdmin);
  const isAdmin = role === 'owner' || role === 'super_admin' || role === 'agency_admin';
  const isAdminOrStaff =
    isAdmin ||
    role === 'developer' ||
    role === 'hosting_manager' ||
    role === 'billing_manager' ||
    role === 'support_staff' ||
    role === 'staff';
  const isClient = role === 'client';

  return (
    <AuthContext.Provider
      value={{
        loading,
        authenticated: Boolean(profile),
        profile,
        organization,
        membership,
        clientRecord,
        workspaces,
        brand,
        isPlatformAdmin,
        isAdminOrStaff,
        isAdmin,
        isClient,
        loginWithGoogle,
        loginWithPassword,
        verifyTwoFactorLogin,
        registerAgency,
        acceptInvite,
        switchWorkspace,
        createWorkspace,
        logout,
        refreshMe,
        refreshBrand,
        getAuthToken,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
