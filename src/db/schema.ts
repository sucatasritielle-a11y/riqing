import Dexie, { type Table } from 'dexie';

export interface Template {
  id: string;
  title: string;
  order: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface Task {
  id: string;
  date: string;
  title: string;
  templateId: string | null;
  source: 'template' | 'adhoc';
  order: number;
  done: 0 | 1;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface Expense {
  id: string;
  date: string;
  amountCents: number;
  categoryId: string;
  note: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface Category {
  id: string;
  name: string;
  order: number;
  isBuiltin: 0 | 1;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface DataSnapshot {
  schemaVersion: 1;
  epoch: number;
  updatedAt: number;
  templates: Template[];
  tasks: Task[];
  expenses: Expense[];
  categories: Category[];
}

export interface MetaRow {
  key: string;
  value: unknown;
}

export const INITIAL_EPOCH = 1;
export const BUILTIN_SEED_AT = 0;

export const BUILTIN_CATEGORIES: ReadonlyArray<{ id: string; name: string }> = [
  { id: 'cat-food', name: '吃饭' },
  { id: 'cat-transport', name: '交通' },
  { id: 'cat-study', name: '学习' },
  { id: 'cat-daily', name: '日用' },
  { id: 'cat-fun', name: '娱乐' },
  { id: 'cat-other', name: '其他' },
];

export class RiqingDB extends Dexie {
  templates!: Table<Template, string>;
  tasks!: Table<Task, string>;
  expenses!: Table<Expense, string>;
  categories!: Table<Category, string>;
  meta!: Table<MetaRow, string>;

  constructor(name = 'riqing') {
    super(name);
    this.version(1).stores({
      templates: 'id, order, updatedAt, deletedAt',
      tasks: 'id, date, templateId, updatedAt, deletedAt, [date+templateId]',
      expenses: 'id, date, categoryId, updatedAt, deletedAt, [date+categoryId]',
      categories: 'id, order, updatedAt, deletedAt',
      meta: 'key',
    });
  }
}

export function createDB(name = 'riqing'): RiqingDB {
  return new RiqingDB(name);
}

/** 事务表清单：凡事务内读写 meta 必须包含 db.meta；必须按 db 实例生成（不能写成模块级常量）。 */
export function snapshotTables(db: RiqingDB): Table[] {
  return [db.templates, db.tasks, db.expenses, db.categories, db.meta];
}
