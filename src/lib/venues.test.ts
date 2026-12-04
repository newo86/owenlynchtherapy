import { describe, it, expect } from 'vitest';
import { inPersonLabel } from './venues';

describe('in-person label', () => {
  it('shows the district of the one address', () => {
    expect(inPersonLabel()).toBe('In person (Dublin 2)');
  });
});
