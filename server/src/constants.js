export const STATUSES = ['new', 'todo', 'in_progress', 'review', 'done', 'cancelled'];
export const OPEN_STATUSES = ['new', 'todo', 'in_progress', 'review'];
export const CLOSED_STATUSES = ['done', 'cancelled'];
export const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
export const PRIORITY_RANK = { low: 0, normal: 1, high: 2, urgent: 3 };
export const ROLES = ['admin', 'manager', 'employee', 'requester'];
export const LINK_TYPES = ['relates', 'blocks', 'duplicates'];
export const PLAN_STATUSES = ['planned', 'in_progress', 'done', 'on_hold', 'cancelled'];
export const PLAN_KINDS = ['initiative', 'project'];
export const PROGRESS_MODES = ['auto', 'count', 'manual'];

// Грубое соответствие сложности (1–5) и трудозатрат в часах.
// Используется как вес задачи в расчёте % выполнения, если не задана оценка в часах.
export const COMPLEXITY_HOURS = { 1: 2, 2: 4, 3: 8, 4: 16, 5: 32 };

// Вес пункта плана без задач и без плановых часов (в часах).
export const DEFAULT_ITEM_WEIGHT = 8;
