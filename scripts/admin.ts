// Grants or removes platform-admin rights (verifying tax rule versions). Run on the server only:
//   npm run admin -- someone@example.com          grant
//   npm run admin -- someone@example.com --revoke  remove
export {};
const { get, run } = await import('../lib/db.ts');
const { audit } = await import('../lib/audit.ts');

const email = process.argv[2]?.trim().toLowerCase();
const revoke = process.argv.includes('--revoke');
if (!email) { console.error('Usage: npm run admin -- <email> [--revoke]'); process.exit(1); }
const user = get<{ id: string }>('SELECT id FROM profiles WHERE email=?', email);
if (!user) { console.error('No account uses that email. Register first.'); process.exit(1); }
run('UPDATE profiles SET is_platform_admin=? WHERE id=?', revoke ? 0 : 1, user.id);
audit({ orgId: null, userId: null, actor: 'system', action: revoke ? 'platform.admin_revoked' : 'platform.admin_granted', resourceType: 'profile', resourceId: user.id });
console.log(`${email} is ${revoke ? 'no longer' : 'now'} a platform admin.`);
