import { randomUUID } from 'crypto';
import type {
  ConditionOp,
  ConditionScalar,
  EvaluateDecision,
  EvaluateRequest,
  EvaluateResult,
  GovernanceTier,
  PolicyBundlePayload,
  PdpState,
  SignedPolicyBundle,
  ToolPolicy,
  ToolPolicyCondition,
} from './types';

export const CONDITION_OPS: readonly ConditionOp[] = [
  'lt',
  'lte',
  'gt',
  'gte',
  'eq',
  'neq',
  'in',
  'not_in',
  'contains',
  'matches_prefix',
] as const;

const CONDITION_OP_SET: ReadonlySet<string> = new Set(CONDITION_OPS);

const TIER_RANK: Record<GovernanceTier, number> = {
  velocity: 1,
  efficiency: 2,
  control: 3,
};

const DECISION_RANK: Record<EvaluateDecision, number> = {
  allow: 0,
  require_approval: 1,
  deny: 2,
};

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const PLAIN_DECIMAL_RE = /^-?\d+(?:\.\d+)?$/;

function maxTier(a: GovernanceTier, b: GovernanceTier): GovernanceTier {
  return TIER_RANK[a] >= TIER_RANK[b] ? a : b;
}

function maxDecision(a: EvaluateDecision, b: EvaluateDecision): EvaluateDecision {
  return DECISION_RANK[a] >= DECISION_RANK[b] ? a : b;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidFieldPath(field: unknown): field is string {
  if (typeof field !== 'string' || field.length === 0) return false;
  const segments = field.split('.');
  for (const seg of segments) {
    if (seg.length === 0 || FORBIDDEN_PATH_SEGMENTS.has(seg)) return false;
  }
  return true;
}

function isConditionScalar(value: unknown): value is ConditionScalar {
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  return false;
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!PLAIN_DECIMAL_RE.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function strictScalarEqual(a: ConditionScalar, b: ConditionScalar): boolean {
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    return typeof a === typeof b && a === b;
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return Number.isFinite(a) && Number.isFinite(b) && a === b;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return a === b;
  }
  return false;
}

function resolveField(
  hints: Record<string, unknown> | undefined,
  fieldPath: string
): { found: true; value: unknown } | { found: false } {
  if (!isPlainRecord(hints)) {
    return { found: false };
  }
  if (
    Object.prototype.hasOwnProperty.call(hints, fieldPath) &&
    hints[fieldPath] !== undefined &&
    hints[fieldPath] !== null
  ) {
    return { found: true, value: hints[fieldPath] };
  }
  const segments = fieldPath.split('.');
  let current: unknown = hints;
  for (const seg of segments) {
    if (!isPlainRecord(current) || !Object.prototype.hasOwnProperty.call(current, seg)) {
      return { found: false };
    }
    current = current[seg];
  }
  if (current === undefined || current === null) {
    return { found: false };
  }
  return { found: true, value: current };
}

function pushUnique(reasons: string[], reason: string): void {
  if (!reasons.includes(reason)) {
    reasons.push(reason);
  }
}

type PredicateOutcome =
  | { status: 'matched' }
  | { status: 'not_matched' }
  | { status: 'type_mismatch' };

function evaluateSinglePredicate(
  op: ConditionOp,
  actual: unknown,
  expected: unknown
): PredicateOutcome {
  if (op === 'lt' || op === 'lte' || op === 'gt' || op === 'gte') {
    const a = parseFiniteNumber(actual);
    const b = parseFiniteNumber(expected);
    if (a === null || b === null) {
      return { status: 'type_mismatch' };
    }
    const matched =
      op === 'lt' ? a < b : op === 'lte' ? a <= b : op === 'gt' ? a > b : a >= b;
    return matched ? { status: 'matched' } : { status: 'not_matched' };
  }

  if (op === 'eq' || op === 'neq') {
    if (!isConditionScalar(actual) || !isConditionScalar(expected)) {
      return { status: 'type_mismatch' };
    }
    const equal = strictScalarEqual(actual, expected);
    const matched = op === 'eq' ? equal : !equal;
    return matched ? { status: 'matched' } : { status: 'not_matched' };
  }

  if (op === 'in' || op === 'not_in') {
    if (
      !isConditionScalar(actual) ||
      !Array.isArray(expected) ||
      !expected.every(isConditionScalar)
    ) {
      return { status: 'type_mismatch' };
    }
    const member = expected.some((candidate) => strictScalarEqual(actual, candidate));
    const matched = op === 'in' ? member : !member;
    return matched ? { status: 'matched' } : { status: 'not_matched' };
  }

  if (op === 'contains' || op === 'matches_prefix') {
    if (typeof actual !== 'string' || typeof expected !== 'string') {
      return { status: 'type_mismatch' };
    }
    const matched =
      op === 'contains' ? actual.includes(expected) : actual.startsWith(expected);
    return matched ? { status: 'matched' } : { status: 'not_matched' };
  }

  return { status: 'type_mismatch' };
}

function strictestEffectOf(rules: unknown[]): EvaluateDecision {
  let strictest: EvaluateDecision = 'require_approval';
  for (const rule of rules) {
    if (!isPlainRecord(rule)) {
      return 'deny';
    }
    const effect = rule.effect;
    if (typeof effect !== 'string' || !(effect in DECISION_RANK)) {
      return 'deny';
    }
    if (effect === 'deny') {
      strictest = 'deny';
    }
  }
  return strictest;
}

/**
 * Exact lookup only. PromptForge compiles each policy entry into the exact names every
 * enforcement point sends, so a name is never parsed, split or grouped here: a name the
 * bundle does not list is unknown, and unknown denies.
 */
export function resolveToolPolicy(
  payload: PolicyBundlePayload,
  toolName: string
): ToolPolicy | null {
  return Object.prototype.hasOwnProperty.call(payload.tools, toolName)
    ? payload.tools[toolName]
    : null;
}

/**
 * Evaluate a tool request against a verified policy bundle payload.
 * Most-restrictive-wins tier and predicate resolution.
 */
export function evaluateAgainstBundle(
  bundle: SignedPolicyBundle,
  request: EvaluateRequest,
  pdpState: PdpState = 'normal'
): EvaluateResult {
  const correlation_id = request.correlation_id || randomUUID();
  const payload = bundle.payload;

  if (pdpState === 'fail_closed') {
    return {
      decision: 'deny',
      tier: 'control',
      requires_approval: true,
      reasons: ['pdp_fail_closed'],
      bundle_version: payload.version,
      correlation_id,
      pdp_state: pdpState,
      category: null,
    };
  }

  const toolPolicy = resolveToolPolicy(payload, request.tool_name);
  if (!toolPolicy) {
    return {
      decision: 'deny',
      tier: 'control',
      requires_approval: true,
      reasons: ['unknown_tool', `tool:${request.tool_name}`],
      bundle_version: payload.version,
      correlation_id,
      pdp_state: pdpState,
      category: null,
    };
  }

  if (!toolPolicy.granted) {
    return {
      decision: 'deny',
      tier: toolPolicy.tier,
      requires_approval: true,
      reasons: ['not_granted', `tool:${request.tool_name}`],
      bundle_version: payload.version,
      correlation_id,
      pdp_state: pdpState,
      category: toolPolicy.category || null,
    };
  }

  const tier = maxTier(payload.default_tier, toolPolicy.tier);
  const baseRequiresApproval =
    toolPolicy.requires_approval || tier === 'control';
  const baseDecision: EvaluateDecision = baseRequiresApproval
    ? 'require_approval'
    : 'allow';

  const reasons: string[] = [`tier:${tier}`];
  if (pdpState === 'grace') reasons.push('grace_period');
  if (pdpState === 'cached') reasons.push('using_cached_bundle');

  const rawRules = toolPolicy.rules as unknown;
  if (rawRules === undefined || (Array.isArray(rawRules) && rawRules.length === 0)) {
    if (baseRequiresApproval) reasons.push('requires_approval');
    return {
      decision: baseDecision,
      tier,
      requires_approval: baseRequiresApproval,
      reasons,
      bundle_version: payload.version,
      correlation_id,
      pdp_state: pdpState,
      // Declared on the entry or absent. Never inferred from the act's name: a host that
      // groups approvals must be told the grouping, not left to guess it from a spelling.
      category: toolPolicy.category || null,
    };
  }

  if (!Array.isArray(rawRules)) {
    reasons.push('rule_malformed');
    return {
      decision: 'deny',
      tier,
      requires_approval: true,
      reasons,
      bundle_version: payload.version,
      correlation_id,
      pdp_state: pdpState,
      category: toolPolicy.category || null,
    };
  }

  const strictestRuleEffect = strictestEffectOf(rawRules);
  let decision: EvaluateDecision = baseDecision;

  for (const entry of rawRules) {
    if (!isPlainRecord(entry)) {
      decision = 'deny';
      pushUnique(reasons, 'rule_malformed');
      continue;
    }

    const op = entry.op;
    if (typeof op !== 'string' || !CONDITION_OP_SET.has(op)) {
      decision = 'deny';
      pushUnique(reasons, 'rule_invalid_operator');
      continue;
    }

    const field = entry.field;
    const effect = entry.effect;
    if (
      !isValidFieldPath(field) ||
      typeof effect !== 'string' ||
      !(effect in DECISION_RANK)
    ) {
      decision = 'deny';
      pushUnique(reasons, 'rule_malformed');
      continue;
    }

    const rule = entry as unknown as ToolPolicyCondition;
    const resolved = resolveField(request.resource_hints, rule.field);
    if (!resolved.found) {
      decision = maxDecision(decision, strictestRuleEffect);
      pushUnique(reasons, `rule_missing_field:${rule.field}`);
      pushUnique(reasons, `rule_fail_closed:${strictestRuleEffect}`);
      continue;
    }

    const outcome = evaluateSinglePredicate(rule.op, resolved.value, rule.value);
    if (outcome.status === 'type_mismatch') {
      decision = maxDecision(decision, strictestRuleEffect);
      pushUnique(reasons, `rule_type_mismatch:${rule.field}`);
      pushUnique(reasons, `rule_fail_closed:${strictestRuleEffect}`);
      continue;
    }

    if (outcome.status === 'matched') {
      decision = maxDecision(decision, rule.effect);
      const tag =
        typeof rule.reason === 'string' && rule.reason.trim().length > 0
          ? rule.reason.trim()
          : `${rule.field}_${rule.op}`;
      pushUnique(reasons, `rule_matched:${tag}`);
    }
  }

  const requires_approval = decision !== 'allow';
  if (decision === 'require_approval') {
    pushUnique(reasons, 'requires_approval');
  }

  return {
    decision,
    tier,
    requires_approval,
    reasons,
    bundle_version: payload.version,
    correlation_id,
    pdp_state: pdpState,
    category: toolPolicy.category || null,
  };
}
