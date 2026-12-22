import { describe, expect, it } from 'vitest';
import { repositoryPathOf } from './repository-path.js';

describe('ISS-2055: one repository path parser for the credential door and the relay', () => {
  it('a GitLab host path of any depth and a GitHub owner/repo both parse', () => {
    expect(repositoryPathOf('thanhnguyen21/sidchat.git')).toBe('thanhnguyen21/sidchat');
    expect(repositoryPathOf('/group/sub/deeper/api.git/')).toBe('group/sub/deeper/api');
    expect(repositoryPathOf('SidCorp-co/forge')).toBe('SidCorp-co/forge');
  });

  it('a path with no namespace, an empty or dot segment, or nothing is none', () => {
    for (const raw of ['', '/', 'sidchat.git', 'a//b', 'a/./b', 'a/../b']) {
      expect(repositoryPathOf(raw), raw).toBeNull();
    }
  });
});
