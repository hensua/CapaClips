/**
 * Phase 0 Payload-First Security Test Specification for CapaClip Firestore Rules.
 * Verifies the "Dirty Dozen" adversarial payloads against /users/{userId} and /users/{userId}/clips/{clipId}.
 */
export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Profile Read',
    operation: 'get',
    path: '/users/userA',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Cross-User PII Read',
    operation: 'get',
    path: '/users/userA',
    auth: { uid: 'userB', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified Email Write',
    operation: 'create',
    path: '/users/userB',
    auth: { uid: 'userB', email_verified: false },
    payload: { uid: 'userB', displayName: 'Test', email: 'b@example.com' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Shadow Field Injection on Profile',
    operation: 'create',
    path: '/users/userA',
    auth: { uid: 'userA', email_verified: true },
    payload: { uid: 'userA', role: 'admin', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'OAuth Token Injection in Linked Channel Map',
    operation: 'update',
    path: '/users/userA',
    auth: { uid: 'userA', email_verified: true },
    payload: {
      linkedYouTube: { id: 'ch1', title: 'My Channel', accessToken: 'ya29.secret' },
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Users Collection List Scraping',
    operation: 'list',
    path: '/users',
    auth: { uid: 'userA', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Path ID Poisoning',
    operation: 'create',
    path: `/users/userA/clips/${'a'.repeat(180)}`,
    auth: { uid: 'userA', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Orphaned Clip Creation Without Parent Profile',
    operation: 'create',
    path: '/users/userNoProfile/clips/clip-1',
    auth: { uid: 'userNoProfile', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Owner Spoofing on Clip',
    operation: 'create',
    path: '/users/userB/clips/clip-1',
    auth: { uid: 'userB', email_verified: true },
    payload: { id: 'clip-1', ownerId: 'userA', mediaId: 'm1', title: 'Spoof' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Client Timestamp Forgery',
    operation: 'create',
    path: '/users/userA',
    auth: { uid: 'userA', email_verified: true },
    payload: { uid: 'userA', createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Oversized Value Poisoning on customHashtags',
    operation: 'update',
    path: '/users/userA',
    auth: { uid: 'userA', email_verified: true },
    payload: { customHashtags: '#tag '.repeat(400) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Immutable createdAt Mutation on Clip',
    operation: 'update',
    path: '/users/userA/clips/clip-1',
    auth: { uid: 'userA', email_verified: true },
    payload: { createdAt: '2025-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
];
