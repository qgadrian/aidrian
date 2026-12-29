// Shared start-row validation, without importing the command guard or its hook dependencies.
import path from 'node:path';
import { isStartClaimId, SESSION_ID } from './handoff-markers.mjs';

// An issue key: a team key and a number, such as ENG-12, or a number alone.
export const ISSUE_KEY = /^(?:[A-Z][A-Z0-9]{0,15}-)?[1-9][0-9]{0,8}$/u;
// Counted attempts plus the bounded pauses on usage/rate limits.
export const ISSUE_ATTEMPTS = 3;
export const LIMIT_WAITS = 24;
export const ATTEMPT_CEILING = ISSUE_ATTEMPTS + LIMIT_WAITS;
// Write-ahead starts are uncertain; settlement may give back the attempt as void.
export const START_OUTCOMES = Object.freeze(['started', 'uncertain', 'unheld', 'void']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const isSession = value => typeof value === 'string' && SESSION_ID.test(value);
export const timeOf = row => typeof row?.at === 'string' && ISO.test(row.at) ? Date.parse(row.at) : Number.NaN;

// Whether the gate could have written this row. Legacy starts have no claim identity.
export const isStartRow = row => row?.event === 'start' && (row.claimId === undefined || isStartClaimId(row.claimId))
  && typeof row.key === 'string' && ISSUE_KEY.test(row.key)
  && Number.isInteger(row.attempt) && row.attempt >= 1 && row.attempt <= ATTEMPT_CEILING && START_OUTCOMES.includes(row.outcome)
  && isSession(row.session) && Number.isFinite(timeOf(row)) && typeof row.cwd === 'string' && path.isAbsolute(row.cwd) && typeof row.name === 'string'
  && (row.outcome !== 'started' || (isSession(row.id) && (row.child === null || isSession(row.child))));
