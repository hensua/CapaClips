# CapaClip Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Strict Ownership**: Every document under `/users/{userId}` and `/users/{userId}/clips/{clipId}` belongs strictly to the authenticated, email-verified user whose `request.auth.uid == userId`.
2. **Master Gate**: Clip documents under `/users/{userId}/clips/{clipId}` cannot be created or updated unless the parent `/users/{userId}` profile document exists.
3. **Zero Token Storage**: No OAuth `accessToken` or `refreshToken` fields are permitted inside `/users/{userId}` linked-account maps (`linkedYouTube`, `linkedTikTok`, `linkedFacebook`) or clip `uploads` maps.
4. **Immutable Ownership & Temporal Integrity**: `uid`, `ownerId`, `id`, and `createdAt` are immutable after creation; `createdAt` and `updatedAt` must equal `request.time`.
5. **Bounded Payloads**: Every string, number, enum, and nested map field is strictly allowlisted (`keys().hasOnly(...)`) and length-bounded.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Profile Read**: Read `/users/userA` with `request.auth == null` -> `PERMISSION_DENIED`.
2. **Cross-User PII Read**: Authenticated as `userB`, read `/users/userA` -> `PERMISSION_DENIED`.
3. **Unverified Email Write**: Authenticated with `email_verified: false`, write `/users/userB` -> `PERMISSION_DENIED`.
4. **Shadow / Ghost Field Injection (Profile)**: Create `/users/userA` including `"role": "admin"` -> `PERMISSION_DENIED`.
5. **OAuth Secret Exfiltration Attempt**: Update `linkedYouTube` with `"accessToken": "ya29.secret"` -> `PERMISSION_DENIED`.
6. **Profile List Scraping**: Perform collection `list` on `/users` -> `PERMISSION_DENIED`.
7. **ID Poisoning**: Write `/users/userA/clips/../../../etc/passwd` or 200-char clip ID -> `PERMISSION_DENIED`.
8. **Orphaned Clip Creation**: Create `/users/userA/clips/clip1` before `/users/userA` exists -> `PERMISSION_DENIED`.
9. **Owner Spoofing on Clip**: Authenticated as `userB`, create `/users/userB/clips/clip1` with `ownerId: "userA"` -> `PERMISSION_DENIED`.
10. **Client Timestamp Forgery**: Create `/users/userA` with `createdAt` in the past instead of `serverTimestamp()` -> `PERMISSION_DENIED`.
11. **Value Poisoning**: Update `/users/userA` `customHashtags` with a 5,000-character string or boolean -> `PERMISSION_DENIED`.
12. **Immutable Field Mutation**: Update `/users/userA/clips/clip1` attempting to modify `createdAt` or `ownerId` -> `PERMISSION_DENIED`.
