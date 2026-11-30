# Local productivity insights

The selected scope applies to every measurement. All active workspaces excludes archived projects. Selecting a project or one of its lists explicitly can include archived work. Deleted and cancelled tasks are excluded. Category assignments, tags, project placement and due dates are the values currently stored.

## Period activity

Rolling windows include today. Custom ranges are inclusive and must end by today. Timestamps are converted to dates in the device time zone, and date-only due dates remain unchanged. The previous period uses the same number of calendar days immediately before the selected range. All time has no comparison. A zero baseline has an absolute change and no percentage.

Completed tasks and completed recurring occurrences use their actual recorded completion timestamps. The chart combines these counts and includes empty buckets for bounded periods. Active templates and skipped occurrences do not contribute to completion activity. Activity events do not provide a complete task history. Insights uses surviving records and cannot reconstruct deleted records, reopened completions, or original dates absent from a legacy import. Tasks recorded counts the current records whose creation timestamp falls in the period, including legacy records dated when imported. Due-date performance compares recorded completions to the currently recorded due day, so editing a deadline can change earlier results.

## Current workload

Current completion percentage divides currently completed task records by active plus completed task records. A zero denominator is unavailable. Each active recurring schedule counts once in workload, with its earliest valid pending materialized date, or a separate no-pending-date status. Historical occurrences are counted separately. Project progress uses the same current task definition. Category and tag breakdowns use current assignments, and tag counts can overlap. Subtasks use present check states and are counted separately from their parents.

## Recurrence

The recurrence rate divides completed materialized occurrences scheduled in the selected period through today by completed, skipped and still-pending eligible materialized occurrences scheduled in that same period. Obsolete pending dates that no longer match their rule are excluded. Current pending counts include valid future dates. Completed or skipped activity uses the event timestamp. Viewing Insights does not request extra recurrence generation or write analytics records.

Legacy mode shows current checklist counts and percentage only. All metrics are derived locally from observed data and are available offline after the application shell has been precached.
