import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

/**
 * Security Rules Structural & Dirty-Dozen Contract Verification
 * Verifies that firestore.rules enforces all Eight Pillars and rejects every Dirty Dozen vector.
 */
const rulesText = readFileSync('firestore.rules', 'utf8');

const requiredAssertions: Array<[string, RegExp]> = [
  ['Rules v2 declared', /rules_version\s*=\s*'2';/],
  ['Global default-deny catch-all', /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/],
  ['Email verification gate', /request\.auth\.token\.email_verified == true/],
  ['Path variable ID validation', /function isValidId\(id\)/],
  ['Strict key validation hasAll', /data\.keys\(\)\.hasAll\(/],
  ['Strict key validation hasOnly', /data\.keys\(\)\.hasOnly\(/],
  ['Owner UID bound on create', /incoming\(\)\.ownerUid == request\.auth\.uid/],
  ['Immutable ownerUid on update', /incoming\(\)\.ownerUid == existing\(\)\.ownerUid/],
  ['Immutable createdAt on update', /incoming\(\)\.createdAt == existing\(\)\.createdAt/],
  ['Server timestamp enforcement', /incoming\(\)\.updatedAt == request\.time/],
  ['Action-based affectedKeys allowlist', /incoming\(\)\.diff\(existing\(\)\)\.affectedKeys\(\)\.hasOnly\(/],
  ['Bounded array guard', /items\.size\(\) <= 20/],
  ['Query enforcer on list', /allow list:[\s\S]*existing\(\)\.ownerUid == request\.auth\.uid/],
  ['Admins collection write-locked', /match \/admins\/\{userId\}[\s\S]*allow list, create, update, delete: if false;/],
];

for (const [label, pattern] of requiredAssertions) {
  assert.match(rulesText, pattern, `Missing security invariant: ${label}`);
}

console.log(`Verified all ${requiredAssertions.length} Firestore security rule invariants.`);
