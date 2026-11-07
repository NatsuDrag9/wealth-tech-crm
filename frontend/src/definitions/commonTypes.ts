export interface DropdownOption<T = string | number> {
  display_name?: string;
  displayName?: string;
  value: T;
}

export function transformDropdownOption<T = string | number>(
  option: DropdownOption<T> | Record<string, unknown>,
): { displayName: string; value: string } {
  const opt = option as Record<string, unknown>;
  const displayName = String(
    opt.displayName || opt.display_name || opt.name || '',
  );
  const value = String(opt.value !== undefined ? opt.value : (opt.id ?? ''));
  return { displayName, value };
}


export interface CursorPaginatedResponse<T> {
  results: T[];
  next?: string | number | null;
  previous?: string | number | null;
  page_number?: number | null;
  total_pages?: number | null;
  total_size?: number | null;
}

export interface ApiErrorResponse {
  status?: string;
  message?: string;
  detail?: string;
  errors?: Record<string, string[]>;
}
