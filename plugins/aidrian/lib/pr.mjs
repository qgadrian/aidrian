// `aidrian pr <review|signoff|signoff-status|settle|ingest|extend|waive|delegate|file-findings|await-review|request|attest|checks|ready-wait|reviewed-head|auto-merge|resolve|disposition|project-hash|product-feedback>`: the pull request review loop's deterministic steps, each in its own
// module. The config's `github` group supplies the reviewer, the round limit, and the check policy.

import { commandConfig } from './config.mjs';
import { projectAt } from './project.mjs';
import { usageLines } from './usage.mjs';

// `checks` exits 3 on a config with errors: its 1 is the failing verdict. `disposition` reads no config, but `--manifest` reads `review.fixSmallGaps`.
const config = (exitCode) => commandConfig(projectAt(process.cwd()), { exitCode });
const ACTIONS = {
  'await-review': async (args) => {
    const project = projectAt(process.cwd());
    return (await import('./pr-await-review.mjs')).runAwaitReview(args, commandConfig(project, { exitCode: 1 }), project);
  },
  review: async (args) => {
    const project = projectAt(process.cwd());
    return (await import('./review/run.mjs')).runReview(args, commandConfig(project, { exitCode: 1 }), project);
  },
  signoff: async (args) => {
    const project = projectAt(process.cwd());
    const checked = commandConfig(project);
    try {
      return await (await import('./review-gate.mjs')).runSignoff(args, project, checked);
    } catch (error) {
      console.error(`aidrian pr signoff: ${error.message}`);
      return 1;
    }
  },
  settle: async (args) => {
    const project = projectAt(process.cwd());
    const checked = commandConfig(project);
    try {
      return await (await import('./review-gate.mjs')).runSettle(args, project, checked);
    } catch (error) {
      console.error(`aidrian pr settle: ${error.message}`);
      return 1;
    }
  },
  ingest: async (args) => {
    const project = projectAt(process.cwd());
    const checked = commandConfig(project);
    try {
      return await (await import('./review-gate.mjs')).runIngest(args, project, checked);
    } catch (error) {
      console.error(`aidrian pr ingest: ${error.message}`);
      return 1;
    }
  },
  extend: async (args) => {
    const project = projectAt(process.cwd());
    const checked = commandConfig(project);
    try {
      return await (await import('./review/extension.mjs')).runExtend(args, project, checked);
    } catch (error) {
      console.error(`aidrian pr extend: ${error.message}`);
      return 1;
    }
  },
  waive: async (args) => {
    const project = projectAt(process.cwd());
    const checked = commandConfig(project);
    try {
      return await (await import('./review/waiver.mjs')).runWaive(args, project, checked);
    } catch (error) {
      console.error(`aidrian pr waive: ${error.message}`);
      return 1;
    }
  },
  delegate: async (args) => {
    const project = projectAt(process.cwd());
    const checked = commandConfig(project);
    try {
      return await (await import('./review/delegation.mjs')).runDelegate(args, project, checked);
    } catch (error) {
      console.error(`aidrian pr delegate: ${error.message}`);
      return 1;
    }
  },
  'file-findings': async (args) => {
    const project = projectAt(process.cwd());
    const checked = commandConfig(project);
    try {
      return await (await import('./review/round-cap-filed.mjs')).runFileFindings(args, project, checked);
    } catch (error) {
      console.error(`aidrian pr file-findings: ${error.message}`);
      return 1;
    }
  },
  'file-residuals': async (args) => {
    const project = projectAt(process.cwd());
    const checked = commandConfig(project);
    try {
      return await (await import('./review/residual-filed.mjs')).runFileResiduals(args, project, checked);
    } catch (error) {
      console.error(`aidrian pr file-residuals: ${error.message}`);
      return 1;
    }
  },
  checks: async (args) => (await import('./pr-checks.mjs')).runChecks(args, config(3)),
  'ready-wait': async (args) => (await import('./pr-ready-wait.mjs')).runReadyWait(args),
  'reviewed-head': async (args) => (await import('./pr-reviewed-head.mjs')).runReviewedHead(args, projectAt(process.cwd())),
  // `auto-merge` reads the team keys from GitHub, and loads the working copy's config only to compare its check lists,
  // so a broken one is its off reason, never an error here.
  'auto-merge': async (args) => (await import('./pr-auto-merge.mjs')).runAutoMergeCommand(args, projectAt(process.cwd())),
  'signoff-status': async (args) => (await import('./pr-signoff-status.mjs')).runSignoffStatus(args, projectAt(process.cwd())),
  // Like `checks`, it exits 3 on a config with errors.
  resolve: async (args) => (await import('./pr-resolve.mjs')).runResolve(args, config(3)),
  disposition: async (args) => (await import('./finding-disposition.mjs')).runDisposition(args),
  // Reads only the current folder's git config, never a project's or its config.json, so a config with errors is no
  // error of it, and no git location variable moves it to another repository.
  'project-hash': async (args) => (await import('./review/from-projects.mjs')).runProjectHash(args),
  // Reads the team keys from GitHub, so a working copy config with errors is no error of `status`; the actions that write
  // take the state folder from `commandConfig`, and exit 3.
  'product-feedback': async (args) => (await import('./pr-product-feedback.mjs')).runProductFeedback(args, projectAt(process.cwd())),
  request: async (args) => {
    const project = projectAt(process.cwd());
    try {
      return (await import('./review/pending.mjs')).runRequest(args, project);
    } catch (error) {
      console.error(`aidrian pr request: ${error.message}`);
      return 1;
    }
  },
  attest: async (args) => {
    const project = projectAt(process.cwd());
    const checked = commandConfig(project);
    try {
      return await (await import('./review-gate.mjs')).runAttest(args, project, checked);
    } catch (error) {
      console.error(`aidrian pr attest: ${error.message}`);
      return 1;
    }
  },
};

export const commands = {
  pr: {
    usage: 'review [PR] [--with-bot] [--max-rounds N] [--quota-fallback agent:NAME|human] [--repo OWNER/NAME] | signoff-status PR --head SHA --json | signoff PR (--flow ID [--overrule INVARIANT --reason TEXT] | --stage NAME) --head SHA [--repo OWNER/NAME] [--check] | signoff PR --flow ID --accept INVARIANT --evidence URL --reason TEXT --head SHA [--repo OWNER/NAME] [--check] | signoff PR --last [--repo OWNER/NAME] [--check] | settle PR --flow ID (--accept INVARIANT --evidence URL | --overrule INVARIANT) --reason TEXT --head SHA --judge AGENT [--repo OWNER/NAME] [--check] | ingest PR --head SHA --source TEXT [--repo OWNER/NAME] [--check] FILE... | extend PR --verdict extend|stop|land --reason TEXT [--head SHA] [--judge AGENT_ID] [--check ID] | extend PR --human approve|deny [--check ID] | waive PR --verdict waive --reason TEXT --judge AGENT_ID [--head SHA] | waive PR --verdict refuse --reason TEXT [--head SHA] [--judge AGENT_ID] | waive PR --gate [--json] | delegate PR --issue N|OWNER/NAME#N|URL [--head SHA] [--repo OWNER/NAME] | file-findings PR --issue N|OWNER/NAME#N|URL [--head SHA] [--repo OWNER/NAME] | file-residuals PR [--security] --brief [--head SHA] [--repo OWNER/NAME] | file-residuals PR [--security] --issue N|OWNER/NAME#N|URL --judge AGENT_ID --verdict-file FILE [--head SHA] [--repo OWNER/NAME] | await-review [PR] [--request] [--max-rounds N] [--head SHA] [--repo OWNER/NAME] | request PR [--kind request|review] [--head SHA] [--repo OWNER/NAME] | attest PR --head SHA --reviewer WHO --findings N --fixed N [--note T] [--repo OWNER/NAME] | attest PR --pass ID --head SHA --reviewer WHO (--findings N --fixed N [--accepted N] | --findings-file FILE) [--settings DIGEST] [--verdicts FILE|-] [--repo OWNER/NAME] | attest PR --check | checks [PR] [-R OWNER/REPO] [--head SHA] [--wait] [--timeout-sec N] [--interval-sec N] [--json] | ready-wait PR [-R [HOST/]OWNER/REPO] [--timeout-sec N] [--interval-sec N] | reviewed-head PR [--repo [HOST/]OWNER/NAME] | auto-merge [PR] [--json] [--check] [--standalone] | resolve URL|NUMBER | disposition --severity S [--likelihood L --affects A] [--cost C] [--cites RULE] [--source bot [--round N]] | disposition --manifest FILE | disposition --vocab | project-hash | product-feedback status PR [--json] | product-feedback record PR [--report FILE] [--items FILE] [--none-found --read-by product-manager] | product-feedback answer PR ITEM DECISION [--by WHO] [--reason T] [--issue K] [--url U] [--doc D] | product-feedback recheck PR ITEM confirmed|reopened [--note T] | product-feedback post PR --body-file FILE | product-feedback items PR [--json] | product-feedback diff PR',
    about: 'run the review plan one step at a time, record a flow or stage sign-off, or with --last the one flow the last review left waiting, ingest images taken outside the tool as captures of one head, record the verdict on one more round past the cap, say whether a judge may rule at the round cap, record its verdict, which the merge guard and auto-merge may take in place of the Human\'s, record the Human\'s answer that leaves the ship decision at the round cap to the session, file a review\'s residuals above low for a product-manager judge under full autonomy, wait for the review bot, record a review the Human asked for or a gate review dispatched, record the review the review gate asks for, give a one-line check verdict, wait until a draft may be marked ready, say whether a session may merge a pull request unasked, check a pull request link and print what a persona audit needs of it, decide what to do with one review finding, print the hashed github.autoMerge.fromProjects entry that lists this checkout\'s repository, or record a pull request\'s product feedback and say when it is owed',
    async run(args) {
      const [action, ...rest] = args;
      if (!Object.hasOwn(ACTIONS, action ?? '')) {
        console.error(usageLines('pr', commands.pr.usage, 'usage: ').join('\n'));
        return 1;
      }
      return ACTIONS[action](rest);
    },
  },
};
