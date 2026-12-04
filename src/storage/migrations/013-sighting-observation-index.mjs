export const migration013 = {
  version: 13,
  name: 'sighting-observation-index',
  // observation_sightings.observation_id references observations(id). Without an index on the child key, deleting
  // one observation makes SQLite's foreign-key check scan every sighting: prune spent an hour on 57,063 deletes
  // against 1.7 million sightings (2026-12-03). A data home may already have this index, created by hand.
  sql: `
    CREATE INDEX IF NOT EXISTS observation_sightings_observation_idx ON observation_sightings(observation_id);
  `,
};
