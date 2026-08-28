import { QueryTypes } from 'sequelize';
import { sequelize } from '../db/models';

/**
 * Names for people, from the platform directory.
 *
 * `core.v_employee_directory` and never the base tables. DATABASE.md §9 calls
 * the view the stable contract, and it matters practically too: our grant on
 * `core.users` is column-level, so `SELECT *` there fails outright, and the view
 * excludes `password_hash` by construction.
 *
 * Shared rather than duplicated per module because there is one right way to
 * read a person on this platform, and a second copy is where the two drift.
 * Crystal One owns identity — this is a read, and there is no local User model.
 */

export interface DirectoryEntry {
  name: string;
  employeeId: string | null;
  designation: string | null;
}

/**
 * Returned as a map, and missing rather than guessed when the directory cannot
 * answer. A caller can render "unavailable"; it cannot un-invent a name.
 */
export async function findDirectoryNames(
  userIds: readonly string[],
): Promise<Map<string, DirectoryEntry>> {
  const out = new Map<string, DirectoryEntry>();
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return out;

  const rows = await sequelize.query<{
    id: string;
    fullName: string | null;
    employeeId: string | null;
    designation: string | null;
  }>(
    `SELECT id, full_name AS "fullName", employee_id AS "employeeId", designation
       FROM core.v_employee_directory
      WHERE id = ANY($1)`,
    { bind: [unique], type: QueryTypes.SELECT },
  );

  for (const r of rows) {
    if (!r.fullName) continue;
    out.set(r.id, {
      name: r.fullName,
      employeeId: r.employeeId,
      designation: r.designation,
    });
  }
  return out;
}

export interface DirectoryPerson extends DirectoryEntry {
  id: string;
}

/**
 * People to enrol, by name or employee number.
 *
 * A read of the platform's view, which DATABASE.md §9 names as the supported
 * interface — this application has no user table and never will. Bounded and
 * requiring at least two characters on purpose: an empty search returning the
 * whole company is a staff directory nobody asked this application to publish.
 */
export async function searchDirectory(
  term: string,
  limit = 20,
): Promise<DirectoryPerson[]> {
  const trimmed = term.trim();
  if (trimmed.length < 2) return [];

  const rows = await sequelize.query<{
    id: string;
    fullName: string | null;
    employeeId: string | null;
    designation: string | null;
  }>(
    `SELECT id, full_name AS "fullName", employee_id AS "employeeId", designation
       FROM core.v_employee_directory
      WHERE status = 'active'
        AND (full_name ILIKE $1 OR employee_id ILIKE $1 OR email ILIKE $1)
      ORDER BY full_name
      LIMIT $2`,
    { bind: [`%${trimmed}%`, Math.min(limit, 50)], type: QueryTypes.SELECT },
  );

  return rows.flatMap((r) =>
    r.fullName
      ? [{ id: r.id, name: r.fullName, employeeId: r.employeeId, designation: r.designation }]
      : [],
  );
}
