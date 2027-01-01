/** @jest-environment node */
import { takePicture } from '../../mcp-servers/browser/src/capture';

const picture = Buffer.from('picture');
const nothingYet = () => new Error('page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot');
const taking = () => jest.fn<Promise<Buffer>, [number]>();

describe('a picture of a page', () => {
  it('is taken again while a browser that has just started has nothing to show', async () => {
    const take = taking().mockRejectedValueOnce(nothingYet()).mockRejectedValueOnce(nothingYet()).mockResolvedValue(picture);
    await expect(takePicture(take, 30_000)).resolves.toBe(picture);
    expect(take).toHaveBeenCalledTimes(3);
  });

  it('says at once what else went wrong', async () => {
    const take = taking().mockRejectedValue(new Error('Target page, context or browser has been closed'));
    await expect(takePicture(take, 30_000)).rejects.toThrow('has been closed');
    expect(take).toHaveBeenCalledTimes(1);
  });

  it('says why there is none when its time is over', async () => {
    const take = taking().mockRejectedValue(nothingYet());
    await expect(takePicture(take, 400)).rejects.toThrow('Unable to capture screenshot');
    expect(take.mock.calls.length).toBeGreaterThan(1);
  });

  it('is not taken again after the call was stopped', async () => {
    const take = taking().mockRejectedValue(nothingYet());
    await expect(takePicture(take, 30_000, AbortSignal.abort())).rejects.toThrow('Unable to capture screenshot');
    expect(take).toHaveBeenCalledTimes(1);
  });
});
