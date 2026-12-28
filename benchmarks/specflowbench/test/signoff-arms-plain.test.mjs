// Signoff study: arm N P H G on each late kind, without any model. Linux and root (unshare), AIGOV_AUDIT_BIN, AIGOV_POLICY_DIR.
import { armTests } from "./signoff-helpers.mjs";

armTests("N");
armTests("P");
armTests("H");
armTests("G");
