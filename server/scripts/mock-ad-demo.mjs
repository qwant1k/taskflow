// Тестовый «домен» для демонстрации входа через AD без настоящего контроллера.
// Запуск: node scripts/mock-ad-demo.mjs → выведет адрес ldap://…; служебная учётка CN=svc-taskflow,OU=Service,DC=kfgd,DC=local / Svc#2026,
// пользователи ivanov, akhmetova, kim, serikov, omarova, zhanov с паролем Demo#2026. Требует dev-зависимости (npm install).
import { startMockAd } from '../test/mock-ad.js';
const BASE = 'DC=kfgd,DC=local';
const G = (cn) => `CN=${cn},OU=Groups,${BASE}`;
let n = 0;
const p = (sam, name, title, dep, groups, extra = {}) => ({ dn: `CN=${name},OU=Staff,${BASE}`, password: 'Demo#2026', attrs: { sAMAccountName: sam, userPrincipalName: `${sam}@kfgd.local`, displayName: name, title, department: dep, mail: `${sam}@kfgd.kz`, telephoneNumber: `+7 (727) 300-${String(100 + n).slice(-3)}`, userAccountControl: '512', memberOf: groups.map(G), objectGUID: Buffer.from(`${String(++n).padStart(2, '0')}11223344556677112233445566771a`, 'hex'), manager: `CN=Сериков Нурлан,OU=Staff,${BASE}`, ...extra } });
const mock = await startMockAd({
  base: BASE, service: { dn: `CN=svc-taskflow,OU=Service,${BASE}`, password: 'Svc#2026' },
  groups: ['TaskFlow-Admins', 'TaskFlow-Managers', 'TaskFlow-Staff'].map((cn) => ({ dn: G(cn), cn })),
  users: [
    p('serikov', 'Сериков Нурлан', 'Директор департамента', 'Управление цифровизации', ['TaskFlow-Managers'], { manager: '' }),
    p('ivanov', 'Иванов Юрий', 'Главный эксперт', 'Управление цифровизации', ['TaskFlow-Admins', 'TaskFlow-Staff']),
    p('akhmetova', 'Ахметова Дана', 'Ведущий специалист', 'Управление цифровизации', ['TaskFlow-Staff']),
    p('kim', 'Ким Павел', 'Главный специалист', 'Управление цифровизации', ['TaskFlow-Staff']),
    p('omarova', 'Омарова Айгерим', 'Специалист', 'Пресс-служба', []),
    p('zhanov', 'Жанов Ерлан', 'Главный бухгалтер', 'Финансовый департамент', []),
  ],
});
console.log(mock.url);
