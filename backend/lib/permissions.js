// Who may do what on the Setup page, beyond opening it. Page access is core's only
// (Access page; requirePage): the page "setup" opens Setup, the page "switch" lets a person
// switch the model and run benchmarks. Changing the policy (limits, tools, the switch list of
// models) is for administrators and developers.
// Only for the role list on the tool settings (administrators and developers always have every tool).
const POLICY_ROLES = ['administrator', 'developer'];

// Core's administrator check (administrators and developers).
async function isPolicyUser(coreApi, user) {
  return Boolean(await coreApi.isAdministrator(user));
}

// Core's page access for the page "switch", at write level (administrators and developers always
// have it; core < 0.1.329 has no levels and ignores the option).
async function canSwitch(coreApi, user) {
  return Boolean(await coreApi.hasPage(user, 'switch', { level: 'write' }));
}

// Express middleware factory; mount after authenticateToken.
const requirePolicy = coreApi => async (req, res, next) => {
  try {
    if (await isPolicyUser(coreApi, req.user)) return next();
  } catch (err) { /* refuse below */ }
  return res.status(403).json({ error: 'Only administrators and developers can change this.' });
};

module.exports = { POLICY_ROLES, isPolicyUser, canSwitch, requirePolicy };
