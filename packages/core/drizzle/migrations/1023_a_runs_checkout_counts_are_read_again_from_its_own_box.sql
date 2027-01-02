-- ISS-2396 c1: the run-progress write's condition held an OR that drizzle's and() did not group, so each
-- box report wrote its run's checkout counts over every pipeline run whose held count differed. The
-- counts are dropped from every run; the box's next report (about a minute) writes each open run's own,
-- and until then the Runners page reads it unread rather than another run's.
UPDATE pipeline_runs SET metadata = metadata - 'runProgress' WHERE metadata ? 'runProgress';
