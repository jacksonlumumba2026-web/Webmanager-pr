# Firestore Security Specification (`website_domain_statuses` & `admins`)

## 1. Data Invariants
1. **Master Deny Default**: Every path not explicitly matched is denied (`allow read, write: if false;`).
2. **Email-Verified Identity Gate**: Only Firebase-authenticated users with `request.auth.token.email_verified == true` may read or write `website_domain_statuses`.
3. **Strict Ownership Binding**: Every `website_domain_statuses/{websiteId}` document binds `ownerUid == request.auth.uid` on creation; `ownerUid`, `websiteId`, `organizationId`, and `createdAt` are immutable on update.
4. **No Client Role Escalation**: `/admins/{userId}` forbids all client `create`, `update`, and `delete` operations.
5. **Path & Payload Bounds**: Every document ID matches `^[a-zA-Z0-9_\-]+$` (`size() <= 128`), strings enforce `.size()` limits, `cnameRecords` and `aRecords` are bounded lists (`<= 20` items) with element type guards, and timestamps must equal `request.time`.
6. **Query Enforcer**: `allow list` on `website_domain_statuses` enforces `isAdmin() || resource.data.ownerUid == request.auth.uid` directly in rules without relying on client `where()` filters alone.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return `PERMISSION_DENIED`)
1. **Unauthenticated Create**: `{ "websiteId": "site-1", "ownerUid": "user-1", ... }` with `request.auth == null`.
2. **Unverified Email Create**: Valid payload with `request.auth.token.email_verified == false`.
3. **Identity Spoofing (Create)**: User `uid-attacker` sets `ownerUid: "uid-victim"`.
4. **Shadow / Ghost Field Injection (Create)**: Valid fields plus `"isVerifiedOverride": true`.
5. **Shadow / Ghost Field Injection (Update)**: Partial update including `"ownerUid"` or `"extraField": 123`.
6. **Privilege Escalation on `/admins`**: Authenticated user attempts `setDoc(doc(db, 'admins', auth.uid), { uid: auth.uid, role: 'admin' })`.
7. **Email Spoof Admin Access**: User with `email == 'jacksonlumumba275@gmail.com'` and `email_verified == false` attempts to list all domain statuses.
8. **Path Poisoning (Oversized ID)**: Target document ID is a 300-character invalid string with spaces/slashes.
9. **Resource Exhaustion / Denial of Wallet (Oversized String)**: `message` > 500 chars or `hostname` > 253 chars.
10. **Array Type Poisoning**: `cnameRecords: [12345]` (number instead of string) or `cnameRecords.size() > 20`.
11. **Timestamp Forgery**: `createdAt: "2020-01-01T00:00:00Z"` or client `Timestamp` != `request.time`.
12. **Blanket List Scrape**: Non-admin authenticated user runs `getDocs(collection(db, 'website_domain_statuses'))` without owner filter (would expose another owner's doc).
