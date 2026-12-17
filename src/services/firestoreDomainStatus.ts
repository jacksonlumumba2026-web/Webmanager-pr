import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db } from '../lib/firebase.ts';
import type {
  DomainDnsSnapshot,
  DomainPropagationStatus,
  WebsiteDomainStatusSummary,
} from '../types/index.ts';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

function isTransientNetworkError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code || '') : '';
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    code === 'unavailable' ||
    msg.includes('client is offline') ||
    msg.includes('could not reach cloud firestore') ||
    msg.includes('[code=unavailable]')
  );
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Mirror constraints verbatim from firebase-blueprint.json
const ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const HOSTNAME_REGEX = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
const MAX_ARRAY_ITEMS = 20;
const MAX_HOST_LEN = 253;
const MAX_MSG_LEN = 500;

function sanitizeList(items: string[]): string[] {
  return items
    .map((item) => String(item || '').trim().slice(0, MAX_HOST_LEN))
    .filter(Boolean)
    .slice(0, MAX_ARRAY_ITEMS);
}

export interface FirestoreDomainStatusRecord {
  websiteId: string;
  organizationId: string;
  ownerUid: string;
  hostname: string;
  targetHost: string;
  cnameRecords: string[];
  aRecords: string[];
  verified: boolean;
  propagationStatus: DomainPropagationStatus;
  message: string;
  updatedAt?: string;
}

export async function syncWebsiteDomainStatusToFirestore(params: {
  websiteId: string;
  organizationId: string;
  domainStatus: DomainDnsSnapshot | WebsiteDomainStatusSummary;
}): Promise<boolean> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    return false;
  }

  const websiteId = params.websiteId.trim().slice(0, 128);
  const organizationId = params.organizationId.trim().slice(0, 128);
  const ownerUid = currentUser.uid.trim().slice(0, 128);
  const hostname = params.domainStatus.hostname.trim().toLowerCase().slice(0, MAX_HOST_LEN);
  const targetHost = (params.domainStatus.targetHost || window.location.hostname)
    .trim()
    .toLowerCase()
    .slice(0, MAX_HOST_LEN);

  if (
    !ID_REGEX.test(websiteId) ||
    !ID_REGEX.test(organizationId) ||
    !ID_REGEX.test(ownerUid) ||
    !HOSTNAME_REGEX.test(hostname) ||
    targetHost.length < 3
  ) {
    return false;
  }

  const cnameRecords = sanitizeList(params.domainStatus.cnameRecords || []);
  const aRecords = sanitizeList(params.domainStatus.aRecords || []);
  const message = (params.domainStatus.message || `DNS checked for ${hostname}`)
    .trim()
    .slice(0, MAX_MSG_LEN);

  const docPath = `website_domain_statuses/${websiteId}`;
  const docRef = doc(db, 'website_domain_statuses', websiteId);

  let existsAlready = false;
  try {
    const existingSnap = await getDoc(docRef);
    existsAlready = existingSnap.exists();
  } catch {
    existsAlready = false;
  }

  try {
    if (existsAlready) {
      await updateDoc(docRef, {
        hostname,
        targetHost,
        cnameRecords,
        aRecords,
        verified: Boolean(params.domainStatus.verified),
        propagationStatus: params.domainStatus.propagationStatus,
        message,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(docRef, {
        websiteId,
        organizationId,
        ownerUid,
        hostname,
        targetHost,
        cnameRecords,
        aRecords,
        verified: Boolean(params.domainStatus.verified),
        propagationStatus: params.domainStatus.propagationStatus,
        message,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return true;
  } catch (error) {
    if (isTransientNetworkError(error)) {
      return false;
    }
    handleFirestoreError(error, existsAlready ? OperationType.UPDATE : OperationType.CREATE, docPath);
  }
}

export function subscribeWebsiteDomainStatuses(
  onData: (records: Record<string, FirestoreDomainStatusRecord>) => void,
  onPermissionError?: (err: Error) => void
): Unsubscribe | null {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    return null;
  }

  const collectionPath = 'website_domain_statuses';
  const isBootstrappedAdmin =
    (currentUser.email || '').toLowerCase() === 'jacksonlumumba275@gmail.com';

  const q = isBootstrappedAdmin
    ? query(collection(db, collectionPath))
    : query(collection(db, collectionPath), where('ownerUid', '==', currentUser.uid));

  return onSnapshot(
    q,
    (snapshot) => {
      const map: Record<string, FirestoreDomainStatusRecord> = {};
      for (const docSnap of snapshot.docs) {
        const data = docSnap.data();
        const updatedAt =
          data.updatedAt && typeof data.updatedAt.toDate === 'function'
            ? data.updatedAt.toDate().toISOString()
            : undefined;
        map[docSnap.id] = {
          websiteId: String(data.websiteId || docSnap.id),
          organizationId: String(data.organizationId || ''),
          ownerUid: String(data.ownerUid || ''),
          hostname: String(data.hostname || ''),
          targetHost: String(data.targetHost || ''),
          cnameRecords: Array.isArray(data.cnameRecords) ? data.cnameRecords.map(String) : [],
          aRecords: Array.isArray(data.aRecords) ? data.aRecords.map(String) : [],
          verified: Boolean(data.verified),
          propagationStatus:
            data.propagationStatus === 'propagated' ||
            data.propagationStatus === 'propagating' ||
            data.propagationStatus === 'not_configured'
              ? data.propagationStatus
              : 'not_configured',
          message: String(data.message || ''),
          updatedAt,
        };
      }
      onData(map);
    },
    (error) => {
      if (isTransientNetworkError(error)) {
        return;
      }
      try {
        handleFirestoreError(error, OperationType.LIST, collectionPath);
      } catch (wrapped) {
        if (onPermissionError && wrapped instanceof Error) {
          onPermissionError(wrapped);
        }
      }
    }
  );
}
