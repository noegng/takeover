// Editorial layer for the 49 recorded Kafka tickets (routing-run.json).
// plain: the problem in plain words, written only from the title the agent saw.
// clue: an exact fragment of input.summary that carries the routing signal.
// question: what a reviewer would check to split ownership, without answering it.
// Never add the Jira decision, a cause the title does not state, or a story about the model's reasoning.

export interface TicketGuide {
  plain: string;
  clue: string;
  question: string;
}

const guides: Record<string, TicketGuide> = {
  // The 12 tickets where skill A disagrees with Jira, then KAFKA-21244 (skill B disagrees).
  'KAFKA-21591': {
    plain: 'Streams group offsets tool shows nothing when the group is empty',
    clue: 'prints nothing for an Empty streams group',
    question: 'Is the output empty because the broker returns no offsets for an Empty group, or because the tool drops them?',
  },
  'KAFKA-21583': {
    plain: 'Return a specific error when committed offsets exceed the batch size limit',
    clue: 'INVALID_COMMIT_OFFSET_SIZE',
    question: 'Which side checks the size and returns the error: the client sending OffsetCommit or the server handling it?',
  },
  'KAFKA-21447': {
    plain: 'Consumer may start fetching new partitions from a pending assignment after fencing',
    clue: 'applying a pending assignment after fencing',
    question: "Is the pending assignment applied by the consumer's membership logic or by Streams code that wraps the consumer?",
  },
  'KAFKA-21308': {
    plain: 'Sticky task assignor overlooks previous members that still have capacity',
    clue: 'a full previous member hides other previous members',
    question: 'Does this StickyTaskAssignor run on the broker for streams groups or inside the Kafka Streams client?',
  },
  'KAFKA-21302': {
    plain: 'Streams group joins rejected when copartitioned topics are listed in another order',
    clue: 'copartition topic ordering differences',
    question: 'Is copartitioning validated by the broker when a member joins, or by the Streams client when it builds the topology?',
  },
  'KAFKA-21298': {
    plain: 'Some results go missing when Kafka recreates a processing task',
    clue: 'lost during task recreation',
    question: "Are the pending resets held by the Streams task lifecycle, or by the consumer's committed offsets?",
  },
  'KAFKA-21297': {
    plain: 'Refactor how limit offsets are updated for standby changelogs',
    clue: 'maybeUpdateLimitOffsetsForStandbyChangelogs',
    question: 'Which class defines this method, and does it run in a client process or on a broker?',
  },
  'KAFKA-21278': {
    plain: 'Interactive queries documentation still describes methods that were removed',
    clue: 'interactive-queries.md',
    question: 'Which public API did the removed methods belong to, and who maintains the documentation for it?',
  },
  'KAFKA-21254': {
    plain: 'Rework how access controls apply to regex topic subscriptions',
    clue: 'regex subscription ACLS',
    question: 'Are these ACLs checked by the broker when it resolves the regex, or by the consumer before it subscribes?',
  },
  'KAFKA-21220': {
    plain: 'Closing a dynamic group member can stall after a poll timeout',
    clue: 'stall with REMAIN_IN_GROUP',
    question: 'Which side stalls: the consumer waiting on its leave request, or the coordinator processing it?',
  },
  'KAFKA-21166': {
    plain: 'Sticky assignor may never settle on a stable assignment',
    clue: 'maybe never converge',
    question: 'Which sticky assignor is meant: a client-side consumer or Streams assignor, or a server-side group assignor?',
  },
  'KAFKA-21140': {
    plain: 'Add randomized tests for the task assignors of streams groups',
    clue: 'randomized testbed',
    question: 'Do the streams group task assignors under test run on the broker or in the Streams client?',
  },
  'KAFKA-21244': {
    plain: 'Broker-side regex subscriptions ignore the setting that excludes internal topics',
    clue: 'do not honor `exclude.internal.topics`',
    question: 'Should the consumer send this client setting along, or should the coordinator apply it when it resolves the regex?',
  },

  // The other 36 tickets, newest first.
  'KAFKA-21738': {
    plain: 'Remove the mapKey flag from the incremental config-change request schema',
    clue: 'IncrementalAlterConfigsRequest',
    question: 'Is this request built by the admin client or handled by the group coordinator?',
  },
  'KAFKA-21726': {
    plain: 'Add two new error codes for group type and group state size',
    clue: 'GROUP_STATE_TOO_LARGE',
    question: 'Which side would return these errors, and which would only need to interpret them?',
  },
  'KAFKA-21671': {
    plain: 'Remove dead code from the request that looks up partition offsets',
    clue: 'ListOffsetsRequest',
    question: 'Is the dead code on the path that builds ListOffsets requests or on the one that answers them?',
  },
  'KAFKA-21614': {
    plain: 'Clean up the shared code that converts time values',
    clue: 'time conversion',
    question: 'Which module contains this conversion code, and which libraries call it?',
  },
  'KAFKA-21566': {
    plain: 'Settle tied votes between server-side assignors by their name',
    clue: 'assignor vote ties',
    question: 'Where is the server assignor chosen when members vote for different assignors?',
  },
  'KAFKA-21493': {
    plain: 'Source tables keep different record headers after restoring from their topic',
    clue: 'store different headers after a restore',
    question: 'Does the header mismatch appear on the restore path or on the normal processing path of the table store?',
  },
  'KAFKA-21409': {
    plain: 'Changing to a regex matching no topics fails to trigger a rebalance',
    clue: "doesn't trigger rebalance",
    question: 'Should the consumer signal the regex change, or should the coordinator detect it and bump the group epoch?',
  },
  'KAFKA-21339': {
    plain: 'Test that async startup works when only some bootstrap servers resolve',
    clue: 'partially resolvable bootstrap servers',
    question: 'Which client code resolves bootstrap addresses during startup?',
  },
  'KAFKA-21325': {
    plain: 'Make asynchronous DNS lookup of bootstrap servers the default behavior',
    clue: 'asynchronous bootstrap DNS resolution',
    question: 'Which configuration default changes, and which clients read it at startup?',
  },
  'KAFKA-21309': {
    plain: 'Pattern-subscribed consumer throws an error when an assigned topic is deleted',
    clue: 'IllegalStateException on Metadata response',
    question: "Is the exception raised while the consumer processes metadata, or while it handles the coordinator's assignment?",
  },
  'KAFKA-21279': {
    plain: 'Failed writes when members leave can lose session timers and stall reassignment',
    clue: 'lose session timers',
    question: 'Are these session timers kept on the broker for each member, or by each client?',
  },
  'KAFKA-21273': {
    plain: 'Speed up the refiner used by Kafka',
    clue: 'refiner performance',
    question: 'Which code path runs the refiner, and where does its cost show up?',
  },
  'KAFKA-21251': {
    plain: 'Streams groups tool can show a global store label clashing with a subtopology',
    clue: 'global store sub-topology label',
    question: "Is the label assigned by the CLI tool, by the Streams topology description, or by the broker's group description?",
  },
  'KAFKA-21229': {
    plain: 'Async consumer gives its commit callback null offsets after a failed commit',
    clue: 'passes null offsets to OffsetCommitCallback',
    question: "Are the offsets dropped in the consumer's commit handling or in the error response it receives?",
  },
  'KAFKA-21180': {
    plain: 'Let users weight tasks differently when Kafka Streams assigns them',
    clue: 'user-defined processing weights',
    question: 'Where would the weights be configured, and which assignor would read them?',
  },
  'KAFKA-21171': {
    plain: 'Repeatedly rebuilding task offset snapshots adds overhead in Streams rebalances',
    clue: 'task offset snapshot rebuilding',
    question: 'Are these snapshots built in the Streams client before heartbeats, or on the broker?',
  },
  'KAFKA-21156': {
    plain: 'Skip an unneeded character array copy when estimating record context memory',
    clue: 'ProcessorRecordContext#residentMemorySizeEstimate',
    question: 'Which library defines ProcessorRecordContext, and who calls its memory estimate?',
  },
  'KAFKA-21088': {
    plain: 'Client telemetry stops for good when building a push payload fails',
    clue: 'stops permanently',
    question: 'Is the telemetry payload built in the client library or by the broker that receives it?',
  },
  'KAFKA-21070': {
    plain: 'State updater leaks task handles when Kafka Streams shuts down uncleanly',
    clue: 'Task Handle Leak',
    question: 'Which thread owns the task handles while the application shuts down?',
  },
  'KAFKA-21059': {
    plain: 'Merge the maximum wait-time tests for share and regular consumers',
    clue: 'maximumTimeToWait',
    question: 'Which classes implement maximumTimeToWait for the two consumer types?',
  },
  'KAFKA-21043': {
    plain: 'Login cache ignores the class loader, keeping credential refresh threads alive',
    clue: 'LoginManager cache omits the class loader',
    question: 'Which security module holds LoginManager, and which clients share its cache?',
  },
  'KAFKA-21034': {
    plain: 'Clear a corrupted global state store when the application starts',
    clue: 'Wipe global store on start up',
    question: 'Which startup step detects that the global store is corrupted?',
  },
  'KAFKA-21024': {
    plain: 'Window store adapter queries skip conversion to the timestamped format',
    clue: 'does not convert results to timestamped format',
    question: 'Which store layer should perform the conversion on the query path?',
  },
  'KAFKA-21009': {
    plain: 'Proposal: policies for record headers in stateful Kafka Streams operations',
    clue: 'record header handling policies',
    question: 'Which operators and stores would apply these header policies?',
  },
  'KAFKA-21008': {
    plain: 'Proposal: filter or mask record headers before state stores persist them',
    clue: 'filtered or masked before persistence',
    question: 'At which layer of the state store would headers be filtered before writing?',
  },
  'KAFKA-20980': {
    plain: 'Proposal: judge record validity by event time in Kafka Streams joins',
    clue: 'event-time-based record validity',
    question: 'Which join operators and window semantics would this change?',
  },
  'KAFKA-20927': {
    plain: 'Add a clientInstanceId method without timeout and deprecate older variants',
    clue: 'clientInstanceId method with no timeout',
    question: 'Which public client interfaces expose clientInstanceId today?',
  },
  'KAFKA-20926': {
    plain: 'Send client identifiers only on the first request of each connection',
    clue: 'initial RPC on each connection',
    question: 'Does the change sit in the request headers the client sends, or in how the broker tracks identity per connection?',
  },
  'KAFKA-20925': {
    plain: 'Add new versions of the remaining RPCs that use request header v3',
    clue: 'all other RPCs',
    question: 'Who owns the shared RPC schemas and the client networking code that sends them?',
  },
  'KAFKA-20924': {
    plain: 'Start using request header version 3 in the two telemetry requests',
    clue: 'GetTelemetrySubscriptions and PushTelemetry',
    question: 'Which code sends these telemetry RPCs, and which code handles them?',
  },
  'KAFKA-20923': {
    plain: 'Declare supported header versions inside the RPC schema definitions',
    clue: 'headerVersions',
    question: 'Which build step reads the RPC schema definitions to generate request classes?',
  },
  'KAFKA-20876': {
    plain: 'Windowed store restore shortcut gives up when the last record is a transaction marker',
    clue: 'is a transaction control record',
    question: "Is the restore optimisation part of Streams state restoration or of the consumer's fetch logic?",
  },
  'KAFKA-20875': {
    plain: 'Header-aware store adapters skip the wrapped state store layers',
    clue: 'bypass the `WrappedStateStore` chain',
    question: 'Which wrapping layers are skipped, and what do they normally add, such as metrics or caching?',
  },
  'KAFKA-20846': {
    plain: 'Streams task assignor receives group data with mutable nested collections',
    clue: 'mutable nested collections',
    question: 'Where is the GroupSpec built before it reaches the TaskAssignor?',
  },
  'KAFKA-20843': {
    plain: 'Custom group assignors can reuse duplicate or built-in names unnoticed',
    clue: 'duplicate or built-in assignor names',
    question: 'Should assignor names be validated in client configuration or when the server registers assignors?',
  },
  'KAFKA-20792': {
    plain: 'Foreign-key left join in Kafka Streams fails with partition -1',
    clue: 'Invalid partition: -1',
    question: "Is the -1 partition computed by the join's subscription logic or by the producer's partitioner?",
  },
};

export function ticketGuide(key: string): TicketGuide {
  const guide = guides[key];
  if (!guide) throw new Error(`ticketGuide: no guide for ${key}`);
  return guide;
}
