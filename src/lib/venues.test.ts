import { describe, it, expect } from 'vitest';
import { inPersonLabel } from './venues';

describe('in-person label', () => {
  it('matches the wording the waiting-list form always had', () => {
    expect(inPersonLabel()).toBe('In person (Dublin 1, or Dublin 2 on Fridays)');
  });
});
