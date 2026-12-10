/**
 * Демо-данные: пользователи, годовой план, задачи, время.
 * Запуск:  npm run seed   (только на пустой базе; пароль всех демо-пользователей: demo12345)
 * НЕ запускайте на рабочей базе.
 */
import { loadConfig } from '../src/config.js';
import { createDb, migrate } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { insert, nowIso } from '../src/util.js';
import { createTask, updateTask } from '../src/services/tasks.js';
import { registerDepartment } from '../src/services/directories.js';

const cfg = loadConfig({ QUIET: '1', ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || 'demo12345' });
const db = createDb(cfg);
await migrate(db);
if (await db('users').first()) {
  console.error('База не пуста — демо-данные не загружены.');
  process.exit(1);
}
const ctx = { db, cfg };
const year = new Date().getUTCFullYear();
const ago = (d, h = 10) => new Date(Date.now() - d * 86400000 + (h - 12) * 3600000).toISOString();
const day = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

const mkUser = async (email, name, role, department) => {
  const entry = await registerDepartment(db, department, 'active');
  return insert(db, 'users', {
    email, name, role, department, department_id: entry?.id ?? null,
    password_hash: hashPassword('demo12345'), active: true, created_at: nowIso(),
  });
};
const admin = await mkUser(cfg.adminEmail, 'Администратор', 'admin', '');
const boss = await mkUser('boss@demo.kz', 'Руководитель Управления', 'manager', 'Управление цифровизации');
const a1 = await mkUser('aidar@demo.kz', 'Айдар Сериков', 'employee', 'Управление цифровизации');
const a2 = await mkUser('dana@demo.kz', 'Дана Ахметова', 'employee', 'Управление цифровизации');
const a3 = await mkUser('pavel@demo.kz', 'Павел Ким', 'employee', 'Управление цифровизации');
const hr = await mkUser('hr@demo.kz', 'Сотрудник HR', 'requester', 'Департамент персонала');
const pr = await mkUser('pr@demo.kz', 'Сотрудник PR', 'requester', 'Пресс-служба');
const U = (id) => ({ id, role: 'manager', department: 'Управление цифровизации' });

const mkPlan = (p) => insert(db, 'plan_items', { description: '', kind: 'project', status: 'in_progress', progress_mode: 'auto', priority: 'normal', created_at: nowIso(), updated_at: nowIso(), ...p });
const epv = await mkPlan({ year, title: 'Развитие ЭПВ (электронные выплаты)', kind: 'initiative', owner_id: boss, start_date: `${year}-01-01`, end_date: `${year}-12-31`, planned_hours: 400, priority: 'high', description: 'Вторая очередь системы, интеграции и безопасность.' });
const epvSec = await mkPlan({ year, title: 'Закрытие замечаний по безопасности ЭПВ', parent_id: epv, owner_id: a1, start_date: `${year}-02-01`, end_date: `${year}-09-30`, planned_hours: 120 });
const portal = await mkPlan({ year, title: 'Внутренний корпоративный портал', owner_id: a2, start_date: `${year}-03-01`, end_date: `${year}-12-15`, planned_hours: 300, priority: 'high' });
const site = await mkPlan({ year, title: 'Поддержка и актуализация сайта', owner_id: a3, start_date: `${year}-01-01`, end_date: `${year}-12-31`, progress_mode: 'count', planned_hours: null });
const asu = await mkPlan({ year, title: 'Развитие ИС «АСУ» (складской учёт)', owner_id: a1, start_date: `${year}-04-01`, end_date: `${year}-11-30`, planned_hours: 160 });
await mkPlan({ year, title: 'Переход на новую версию 1С', owner_id: boss, start_date: `${year + 0}-09-01`, end_date: `${year}-12-31`, status: 'planned', planned_hours: 80 });

// Закрытые задачи (история для отчётов и «аналогов» ИИ)
async function closed(title, who, planId, est, hoursSpent, daysAgoClosed, extra = {}) {
  const id = await createTask(ctx, U(boss), { title, description: extra.description || '', assignee_id: who, plan_item_id: planId, estimate_hours: est, complexity: extra.complexity, requester_department: extra.dep || 'Управление цифровизации', type: extra.type, form_values: extra.form_values });
  await updateTask(ctx, U(who), id, { status: 'in_progress' });
  await updateTask(ctx, U(who), id, { status: 'done' });
  const created = ago(daysAgoClosed + 3);
  const closedAt = ago(daysAgoClosed);
  await db('tasks').where({ id }).update({ created_at: created, started_at: new Date(Date.parse(closedAt) - (hoursSpent * 2.2 + 3) * 3600000).toISOString(), closed_at: closedAt, updated_at: closedAt });
  const secs = Math.round(hoursSpent * 3600);
  const start = new Date(Date.parse(closedAt) - secs * 1000).toISOString();
  await insert(db, 'time_entries', { task_id: id, user_id: who, started_at: start, ended_at: closedAt, seconds: secs, source: 'timer', note: '', created_at: closedAt });
  return id;
}
await closed('Обновить контакты на странице «О фонде»', a3, site, 1, 0.8, 20, { dep: 'Пресс-служба', description: 'Изменить телефоны и адрес на сайте.' });
await closed('Заменить баннер на главной странице сайта', a3, site, 2, 1.5, 15, { dep: 'Пресс-служба', description: 'Новый баннер по кампании финансовой грамотности.' });
await closed('Добавить раздел «Вакансии» на сайт', a3, site, 6, 5.5, 9, { dep: 'Департамент персонала', description: 'Новый раздел с формой отклика и выгрузкой откликов.', complexity: 3 });
await closed('Исправить ошибку в форме обратной связи на сайте', a3, site, 2, 7, 6, {
  type: 'bug', dep: 'Пресс-служба', description: 'Форма обратной связи на сайте не отправляет письма.',
  form_values: { steps: 'Заполнить форму обратной связи и нажать «Отправить».', expected: 'Сообщение поступает заказчику по почте.' },
});
await closed('Устранить замечание по хранению паролей в ЭПВ', a1, epvSec, 16, 14, 18, { complexity: 4, description: 'Перейти на соль и стойкое хеширование паролей.' });
await closed('Переписать спецификацию аутентификации ЭПВ', a1, epvSec, 12, 10.5, 12, { complexity: 4 });
await closed('Журнал аудита действий операторов ЭПВ', a1, epv, 20, 26, 5, { complexity: 4 });
await closed('Карточка сотрудника в портале: прототип', a2, portal, 10, 9, 14, { complexity: 3 });
await closed('Интеграция портала с AD: вход через доменную учётную запись', a2, portal, 24, 30, 7, { complexity: 5, description: 'LDAP-вход, синхронизация подразделений.' });
await closed('Выгрузка остатков склада в Excel (АСУ)', a1, asu, 6, 5, 3, { complexity: 2 });
await closed('Отчёт по списанию материалов за квартал (АСУ)', a3, asu, 8, 8.5, 2, { complexity: 3 });

// Открытые задачи
const open = async (title, o = {}) => createTask(ctx, U(boss), { title, ...o });
const t1 = await open('Бронирование переговорных: календарь и правила', { assignee_id: a2, plan_item_id: portal, estimate_hours: 20, complexity: 3, description: 'Календарь, права на бронирование, интеграция с почтой.' });
await updateTask(ctx, U(a2), t1, { status: 'in_progress' });
const t2 = await open('Лента новостей портала', { assignee_id: a2, plan_item_id: portal, estimate_hours: 14, due_date: day(5) });
await updateTask(ctx, U(a2), t2, { status: 'review' });
await open('Интеграция портала с 1С ЗУП (отпуска, кадры)', { assignee_id: a2, plan_item_id: portal, estimate_hours: 40, complexity: 5, due_date: day(-3), priority: 'high' });
const t4 = await open('Двухфакторная аутентификация операторов ЭПВ', { assignee_id: a1, plan_item_id: epvSec, estimate_hours: 24, complexity: 4, priority: 'urgent', due_date: day(10) });
await updateTask(ctx, U(a1), t4, { status: 'in_progress' });
const sub = await createTask(ctx, U(boss), { title: 'Выбор метода второго фактора', parent_id: t4, estimate_hours: 4, assignee_id: a1 });
await updateTask(ctx, U(a1), sub, { status: 'done' });
await createTask(ctx, U(boss), { title: 'Реализация TOTP', parent_id: t4, estimate_hours: 12, assignee_id: a1 });
await open('Роли и права в АСУ: матрица доступа', { assignee_id: a1, plan_item_id: asu, estimate_hours: 12 });
await open('Сделать резервное копирование вложений портала', { plan_item_id: portal, estimate_hours: 6 });

// Заявки от смежных подразделений
await createTask(ctx, { id: hr, role: 'requester', department: 'Департамент персонала' }, { title: 'Изменить данные на сайте: график работы приёмной', description: 'Приёмная работает с 9:00 до 18:00, обед 13:00–14:00. Просьба обновить на странице «Контакты».', priority: 'high', due_date: day(2) });
await createTask(ctx, { id: pr, role: 'requester', department: 'Пресс-служба' }, { title: 'Поправить данные на сайте — контакты в разделе «О фонде»', description: 'Контакты устарели, нужно изменить.' });
const rq = await createTask(ctx, { id: pr, role: 'requester', department: 'Пресс-служба' }, { title: 'Опубликовать пресс-релиз на сайте', description: 'Релиз во вложении, опубликовать до конца недели.', due_date: day(4) });
await updateTask(ctx, { ...U(admin), role: 'admin' }, rq, { status: 'todo', assignee_id: a3, plan_item_id: site, estimate_hours: 1 });

await db.destroy();
console.log('Демо-данные загружены. Войдите: boss@demo.kz / aidar@demo.kz / hr@demo.kz  (пароль demo12345)');
