import type { RiqingDB } from '../db/schema';
import { isConfigured, markDirty, scheduleSync } from '../sync/sync';
import { notifyChange } from './store';

/** 本地写操作成功后统一调用：刷新界面；仅在已配置同步（token && gistId）时置 dirty 并排同步 */
export function afterWrite(db: RiqingDB): void {
  notifyChange();
  if (isConfigured()) {
    markDirty();
    scheduleSync(db);
  }
}
