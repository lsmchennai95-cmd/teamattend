import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = resolve(process.cwd(), 'supabase/migrations');

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

describe('Static PostgreSQL migration type, trigger, and encoding safety audit', () => {
  const migrationFiles = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  it('prevents uncast bigint subscripts (WITH ORDINALITY, count, row_number, BIGINT vars) with jsonb -> / ->>', () => {
    for (const file of migrationFiles) {
      const code = stripSqlComments(readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8'));

      // 1. WITH ORDINALITY alias ordinal columns (bigint) used directly inside -> (alias.ord - 1) without ::INT/::INTEGER/::TEXT
      const ordAliases = [...code.matchAll(/WITH\s+ORDINALITY\s+(?:AS\s+)?\w+\s*\(([^)]+)\)/gi)].map((m) => {
        const cols = m[1].split(',').map((s) => s.trim().split(/\s+/)[0]);
        return cols[cols.length - 1];
      });
      for (const ordCol of new Set(ordAliases)) {
        // Match `-> ( <expr mentioning ordCol> )` where inner cast to ::INT/::INTEGER/::INT4/::TEXT is absent
        const ordSubscriptRe = new RegExp(`->\\s*\\(([^\\n]*?\\b${ordCol}\\b[^\\n]*?)\\)(?!\\s*::\\s*(?:INT|INTEGER|INT4|TEXT))`, 'gi');
        const matches = [...code.matchAll(ordSubscriptRe)].filter((m) => {
          // Check specifically whether the immediate subscript expression ends with ::INT/::INTEGER/::INT4/::TEXT
          const slice = code.slice(m.index ?? 0);
          const openIdx = slice.indexOf('(');
          if (openIdx < 0) return true;
          let depth = 0;
          let closeIdx = -1;
          for (let i = openIdx; i < slice.length; i++) {
            if (slice[i] === '(') depth++;
            else if (slice[i] === ')') {
              depth--;
              if (depth === 0) {
                closeIdx = i;
                break;
              }
            }
          }
          if (closeIdx < 0) return true;
          const expr = slice.slice(openIdx, closeIdx + 1);
          return !/::\s*(?:INT|INTEGER|INT4|TEXT)\s*\)$/i.test(expr);
        });
        expect(matches, `${file}: uncast ordinal column "${ordCol}" passed to jsonb ->`).toEqual([]);
      }

      // 2. count(*) / row_number() / rank() / dense_rank() (bigint) passed uncast to jsonb ->
      expect(code, `${file}: bigint aggregate/window passed uncast to jsonb ->`).not.toMatch(
        /->>?\s*\([^;\n]*\b(?:count|row_number|rank|dense_rank|ntile)\s*\([^)]*\)[^;\n]*\)/gi,
      );

      // 3. Variables declared BIGINT passed uncast to jsonb ->
      const bigintVars = [...code.matchAll(/\b(v_[a-zA-Z0-9_]+)\s+(?:BIGINT|INT8)\b/gi)].map((m) => m[1]);
      for (const v of new Set(bigintVars)) {
        const varSubRe = new RegExp(`->>?\\s*\\(\\s*${v}(?:\\s*[+-]\\s*\\d+)?\\s*\\)`, 'gi');
        expect(code, `${file}: BIGINT variable "${v}" passed uncast to jsonb ->`).not.toMatch(varSubRe);
      }
    }
  });

  it('prevents flat empty jsonb array concatenation bug (|| []::JSONB) on accumulator arrays', () => {
    for (const file of migrationFiles) {
      const code = stripSqlComments(readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8'));
      expect(code, `${file}: appending '[]'::JSONB directly flattens to 0 elements; use jsonb_build_array('[]'::JSONB)`).not.toMatch(
        /v_item_existing_sources\s*:=\s*v_item_existing_sources\s*\|\|\s*'[\s]*\[\][\s]*'::JSONB/i,
      );
      expect(code, `${file}: appending '[]'::JSONB directly flattens to 0 elements`).not.toMatch(
        /v_exp_(?:req|att)_ids\s*:=\s*v_exp_(?:req|att)_ids\s*\|\|\s*'[\s]*\[\][\s]*'::JSONB/i,
      );
    }
  });

  it('enforces PostgreSQL 0A000 rules on all REFERENCING transition-table triggers', () => {
    for (const file of migrationFiles) {
      const code = stripSqlComments(readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8'));
      const triggers = code.match(/CREATE\s+TRIGGER[\s\S]*?;/gi) ?? [];
      for (const trg of triggers) {
        if (/\bREFERENCING\b/i.test(trg)) {
          expect(trg, `${file}: transition table trigger must not use UPDATE OF`).not.toMatch(/\bUPDATE\s+OF\b/i);
          expect(trg, `${file}: transition table trigger must target a single DML event`).not.toMatch(
            /\b(INSERT|UPDATE|DELETE)\s+OR\s+(INSERT|UPDATE|DELETE)\b/i,
          );
          expect(trg, `${file}: transition table trigger must be AFTER`).toMatch(/\bAFTER\s+(INSERT|UPDATE|DELETE)\b/i);
        }
      }
    }
  });

  it('verifies 202612210003 keeps clean UTF-8 encoding, exact signatures, and internal REVOKE ACLs', () => {
    const m03 = readFileSync(resolve(MIGRATIONS_DIR, '202612210003_fix_sandwich_planner_types.sql'), 'utf8');
    expect(m03).not.toContain('\u00E2\u20AC'); // no UTF-8/Win-1252 mojibake
    expect(m03).toContain('CREATE OR REPLACE FUNCTION public._plan_leave_and_sandwich(');
    expect(m03).toContain('CREATE OR REPLACE FUNCTION public._recompute_employee_policy_charges(');
    expect(m03).toContain('REVOKE ALL ON FUNCTION public._plan_leave_and_sandwich(');
    expect(m03).toContain('REVOKE ALL ON FUNCTION public._recompute_employee_policy_charges(UUID, TEXT) FROM PUBLIC, anon, authenticated;');
    expect(m03).toContain("COALESCE(v_item_existing_sources->((u.ord - 1)::INT), '[]'::JSONB) AS existing_sources");
    expect(m03).toContain("COALESCE(v_exp_req_ids->((u.ord - 1)::INT), '[]'::JSONB) AS req_ids_json");
    expect(m03).toContain("COALESCE(v_exp_att_ids->((u.ord - 1)::INT), '[]'::JSONB) AS att_ids_json");
    expect(m03).toContain("v_item_existing_sources := v_item_existing_sources || jsonb_build_array('[]'::JSONB);");
    // Must NOT contain DDL modifying tables, rows, or balances
    const m03Code = stripSqlComments(m03);
    expect(m03Code).not.toMatch(/\b(?:CREATE|ALTER|DROP)\s+TABLE\b/i);
    expect(m03Code).not.toMatch(/\b(?:TRUNCATE)\b/i);
    expect(m03Code).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(m03Code).not.toMatch(/\bGRANT\s+EXECUTE\b/i);
  });
});
