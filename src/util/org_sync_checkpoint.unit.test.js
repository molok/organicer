import { getOrgSyncCheckpoint, saveOrgSyncCheckpoint } from './org_sync_checkpoint';

describe('Org sync checkpoint', () => {
  afterEach(() => localStorage.clear());

  test('stores a device-local checkpoint for the current backend namespace', () => {
    const client = { type: 'GitLab', binaryCacheNamespace: 'GitLab:test-project' };
    const checkpoint = { branch: 'main', sha: 'commit-123' };

    expect(saveOrgSyncCheckpoint(client, checkpoint)).toBe(true);
    expect(getOrgSyncCheckpoint(client)).toEqual(checkpoint);
    expect(localStorage.getItem('orgSyncCheckpoint:GitLab%3Atest-project')).not.toBeNull();
  });

  test('does not reuse a checkpoint from a different repository', () => {
    saveOrgSyncCheckpoint({ binaryCacheNamespace: 'GitLab:project-a' }, { sha: 'a' });

    expect(getOrgSyncCheckpoint({ binaryCacheNamespace: 'GitLab:project-b' })).toBeNull();
  });
});
