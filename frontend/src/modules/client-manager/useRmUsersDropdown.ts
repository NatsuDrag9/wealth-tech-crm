import { useMemo } from 'react';
import {
  useGetGroupsDropdownQuery,
  useGetUsersDropdownQuery,
} from '@/services/api/userManagerApi';
import {
  transformDropdownBackendToFrontend,
  type DropdownType,
} from '@/types/genericTypes';

/**
 * Fetches Relationship Manager dropdown options, scoped to the Sales department when present.
 */
export function useRmUsersDropdown(): {
  rmOptions: DropdownType[];
  isLoading: boolean;
} {
  const { data: groupOptions = [], isLoading: isGroupsLoading } = useGetGroupsDropdownQuery();

  const salesGroupId = useMemo(() => {
    const match = groupOptions
      .map((opt) => transformDropdownBackendToFrontend(opt))
      .find((opt) => opt.displayName.trim().toLowerCase() === 'sales');
    return match?.value;
  }, [groupOptions]);

  const { data: userOptions = [], isLoading: isUsersLoading } = useGetUsersDropdownQuery(
    salesGroupId ? { groupId: salesGroupId } : undefined,
    { skip: isGroupsLoading },
  );

  const rmOptions = useMemo<DropdownType[]>(
    () => userOptions.map((opt) => transformDropdownBackendToFrontend(opt)),
    [userOptions],
  );

  return {
    rmOptions,
    isLoading: isGroupsLoading || isUsersLoading,
  };
}
