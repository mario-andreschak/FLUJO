/**
 * The Fleet page tests offer the sizes RunPod really offers (#1894). A page test once proved a storage choice with a
 * GPU size the adapter never sends, so the choice could not be used in the real app.
 */
import { runpodAdapter } from '@/backend/services/fleet/providers/runpod';
import { fleetFixture } from '../fixtures/fleet/fleetFixture';

it('offers exactly the RunPod sizes runpodAdapter.sizes() answers', () => {
  expect(fleetFixture().machinesInfo.sizes.runpod).toEqual(runpodAdapter.sizes());
});
