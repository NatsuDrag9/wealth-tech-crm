import type { PermissionCode } from '@/constants/authConstants';
import type { PermissionItem } from '@/definitions/tableTypes';

export interface DropdownTypeBackendFormat {
  display_name?: string;
  displayName?: string;
  name?: string;
  value?: string | number;
  id?: string | number;
}

export interface DropdownType {
  displayName: string;
  value: string;
}

export function transformDropdownBackendToFrontend(
  item: DropdownTypeBackendFormat,
): DropdownType {
  const displayName = String(
    item.displayName || item.display_name || item.name || '',
  );
  const value = String(item.value !== undefined ? item.value : (item.id ?? ''));

  return {
    displayName,
    value,
  };
}

export function transformPermissionBackendToFrontend(
  raw: unknown,
): PermissionItem {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawMongoId = Reflect.get(item, '_id');
  const id = (item.id ?? rawMongoId ?? '') as number | string;
  const codename = String(item.codename || item.name || '') as PermissionCode;

  let name = '';
  if (item.displayName) {
    name = String(item.displayName);
  } else if (item.codename && item.name) {
    name = String(item.name);
  } else {
    name = String(item.name || item.codename || '');
  }

  const contentType = String(item.contentType || item.content_type || item.resource || '');

  return {
    id,
    codename,
    name,
    content_type: contentType,
  };
}
