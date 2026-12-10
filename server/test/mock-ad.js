// Минимальная имитация Active Directory для тестов (на базе ldapjs-сервера).
import ldap from 'ldapjs';

const unescapeBytes = (v) => Buffer.from(String(v).replace(/\\([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
const lc = (s) => String(s).toLowerCase();
// ldapjs выводит не-ASCII символы DN в виде \xx — приводим всё к одному виду для сравнения
const normDn = (dn) => lc(ldap.parseDN(String(dn)).toString().replace(/\s/g, ''));

function getAttr(entry, name) {
  const k = Object.keys(entry.attrs).find((x) => lc(x) === lc(name));
  if (lc(name) === 'distinguishedname') return [entry.dn];
  if (!k) return [];
  const v = entry.attrs[k];
  return Array.isArray(v) ? v : [v];
}

function match(f, e) {
  switch (f.type) {
    case 'AndFilter': return f.filters.every((x) => match(x, e));
    case 'OrFilter': return f.filters.some((x) => match(x, e));
    case 'NotFilter': return !match(f.filter, e);
    case 'PresenceFilter': return getAttr(e, f.attribute).length > 0;
    case 'EqualityFilter': {
      const vals = getAttr(e, f.attribute);
      if (lc(f.attribute) === 'objectguid') {
        const want = unescapeBytes(f.value).toString('hex');
        return vals.some((v) => Buffer.isBuffer(v) && v.toString('hex') === want);
      }
      const want = lc(unescapeBytes(f.value).toString('utf8'));
      return vals.some((v) => lc(v) === want);
    }
    case 'ExtensibleFilter': { // правило «в цепочке» имитируем прямым членством
      const want = lc(unescapeBytes(f.value).toString('utf8'));
      if (lc(f.attribute) === 'member') return getAttr(e, 'member').some((v) => lc(v) === want);
      return getAttr(e, f.attribute).some((v) => lc(v) === want);
    }
    default: return false;
  }
}

export async function startMockAd({ base, service, users = [], groups = [] }) {
  const server = ldap.createServer();
  const state = { users, groups, binds: [] };
  const entries = () => [
    ...state.users.map((u) => ({ dn: u.dn, attrs: { objectClass: ['top', 'person', 'user'], objectCategory: 'person', ...u.attrs } })),
    ...state.groups.map((g) => ({ dn: g.dn, attrs: { objectClass: ['top', 'group'], cn: g.cn, sAMAccountName: g.cn, member: state.users.filter((u) => (u.attrs.memberOf || []).some((m) => lc(m) === lc(g.dn))).map((u) => u.dn) } })),
  ];

  const deny = (res, next, data) => {
    res.diagnosticMessage = `80090308: LdapErr: DSID-0C09044E, comment: AcceptSecurityContext error, data ${data}, v4563`;
    res.end(49); // invalidCredentials
    return next();
  };
  server.bind(base, (req, res, next) => {
    const dn = normDn(req.dn.toString());
    const pw = String(req.credentials);
    state.binds.push(dn); if (process.env.MOCK_DEBUG) console.error('BIND', dn);
    if (dn === normDn(service.dn)) {
      if (pw === service.password) { res.end(); return next(); }
      return deny(res, next, '52e');
    }
    const u = state.users.find((x) => normDn(x.dn) === dn);
    if (!u || u.password !== pw) return deny(res, next, '52e');
    if (u.locked) return deny(res, next, '775');
    if ((Number(u.attrs.userAccountControl) & 2) === 2) return deny(res, next, '533');
    res.end();
    return next();
  });

  server.search(base, (req, res, next) => { try { return handleSearch(req, res, next); } catch (e) { console.error('MOCK SEARCH CRASH', e.stack); throw e; } });
  function handleSearch(req, res, next) {
    if (process.env.MOCK_DEBUG) console.error('SEARCH', req.scope, req.filter.toString());
    const scopeBase = req.scope === 'base' || req.scope === 0;
    const dn = normDn(req.dn.toString());
    if (scopeBase) {
      if (dn === normDn(base)) { res.attributes = ['*']; res.send({ dn: base, attributes: { distinguishedName: base } }); }
      res.end();
      return next();
    }
    for (const e of entries()) {
      if (!normDn(e.dn).endsWith(dn)) continue;
      if (!match(req.filter, e)) continue;
      res.attributes = ['*'];
      res.send({ dn: e.dn, attributes: { distinguishedName: e.dn, ...e.attrs } });
    }
    res.end();
    return next();
  }

  server.on('error', (e) => { if (process.env.MOCK_DEBUG) console.error('MOCK ERROR', e.cause?.()?.stack || e.stack); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `ldap://127.0.0.1:${server.address().port}`, state, close: () => new Promise((r) => server.close(r)) };
}
