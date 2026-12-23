# Festora AI Security Specification (TDD)

## 1. Data Invariants
1. **Isolated PII**: User profile PII (`email`, `displayName`, `photoURL`) lives exclusively at `/users/{userId}/private/profile` and is readable/writable only by `request.auth.uid == userId` with `request.auth.token.email_verified == true`.
2. **Strict Document Ownership**: Every saved document at `/users/{userId}/documents/{documentId}` must have `ownerId == userId == request.auth.uid` and `id == documentId`.
3. **Master Gate on Subcollections**: Pages (`/pages/{pageId}`), chat messages (`/messages/{messageId}`), and document insights (`/meta/insights`) require the parent document `/users/{userId}/documents/{documentId}` to exist and belong to `request.auth.uid`.
4. **Immutable Ownership & Timestamps**: `ownerId`, `id`, `documentId`, and `createdAt` cannot be modified after creation. `createdAt` and `updatedAt` must equal `request.time`.
5. **No Shadow Fields or Oversized Payloads**: Every write validates required + allowed keys via `hasAll` / `hasOnly` and bounds every string, integer, and list. Insights use native Firestore maps and bounded lists (no serialized JSON blobs).
6. **Zero Public Storage**: No guest data or authenticated PDFs are ever publicly readable or served via static directories.
7. **Guest Isolation**: Guest sessions never read or write `/users/{userId}/documents/{documentId}/meta/insights`; guest insights stay exclusively in ephemeral session memory.

## 2. The "Dirty Dozen+" Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. **Cross-user document read**: User B attempts `get /users/userA/documents/doc1`.
2. **Cross-user document list**: User B attempts `list /users/userA/documents`.
3. **Identity spoofing on create**: User A creates `/users/userA/documents/doc1` with `{ ownerId: "userB" }`.
4. **Unverified email write**: User with `email_verified: false` creates `/users/userA/private/profile`.
5. **Shadow/ghost field injection**: User A creates `/users/userA/documents/doc1` adding `{ isAdmin: true }`.
6. **ID poisoning**: User A creates `/users/userA/documents/<200-char-invalid-id!@#>` or mismatched `id != documentId`.
7. **Timestamp spoofing**: User A creates `/users/userA/documents/doc1` with client-provided `createdAt` != `request.time`.
8. **Oversized PDF claim**: User A creates `/users/userA/documents/doc1` with `sizeBytes: 999999999` (> 20 MB).
9. **Immutable owner hijack on update**: User A updates `/users/userA/documents/doc1` attempting to change `ownerId` to `userB`.
10. **Value poisoning on update**: User A updates `filename` to a non-string boolean or >160-character string.
11. **Orphaned page/message/insights write**: User A creates `/users/userA/documents/nonexistent/pages/1` or `/meta/insights` without a parent document.
12. **PII cross-read**: User B attempts `get /users/userA/private/profile`.
13. **Cross-user insights read/write/delete**: User B attempts `get`/`create`/`update`/`delete` on `/users/userA/documents/doc1/meta/insights`.
14. **Insights list scraping**: User A or B attempts `list /users/userA/documents/doc1/meta` (always denied).
15. **Arbitrary meta doc ID**: User A attempts to write `/users/userA/documents/doc1/meta/arbitrary` (`metaId != 'insights'`).
16. **Insights shadow field / oversized array / immutable createdAt tamper**: User A injects `extraField` inside top-level or nested `summary`/`eventInfo`/`meta`, writes >8 questions, or modifies `ownerId`/`documentId`/`createdAt` on update.
