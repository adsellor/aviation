/// <reference types="bun-types" />
import { beforeEach, describe, expect, it, mock } from 'bun:test';
import {
  createVideoViewAttachmentState,
  detachVideoView,
  syncVideoViewAttachment,
} from '../video/components/videoViewAttachment';

type Engine = object;

type TestView = {
  attachEngine: ReturnType<typeof mock>;
  detachEngine: ReturnType<typeof mock>;
};

function createView(): TestView {
  return {
    attachEngine: mock(() => {}),
    detachEngine: mock(() => {}),
  };
}

let firstEngine: Engine;
let secondEngine: Engine;

beforeEach(() => {
  firstEngine = {};
  secondEngine = {};
});

describe('video view attachment state', () => {
  it('detaches on explicit cleanup', () => {
    const state = createVideoViewAttachmentState<Engine>();
    const view = createView();

    syncVideoViewAttachment(state, view, firstEngine);
    detachVideoView(state);

    expect(view.attachEngine).toHaveBeenCalledWith(firstEngine);
    expect(view.detachEngine).toHaveBeenCalledTimes(1);
    expect(state.view).toBeNull();
    expect(state.engine).toBeNull();
  });

  it('detaches an old native ref before attaching a replacement to the same engine', () => {
    const state = createVideoViewAttachmentState<Engine>();
    const firstView = createView();
    const secondView = createView();

    syncVideoViewAttachment(state, firstView, firstEngine);
    syncVideoViewAttachment(state, secondView, firstEngine);

    expect(firstView.attachEngine).toHaveBeenCalledWith(firstEngine);
    expect(firstView.detachEngine).toHaveBeenCalledTimes(1);
    expect(secondView.attachEngine).toHaveBeenCalledWith(firstEngine);
    expect(state.view).toBe(secondView);
    expect(state.engine).toBe(firstEngine);
  });

  it('detaches the previous engine before attaching a new one to the same native view', () => {
    const state = createVideoViewAttachmentState<Engine>();
    const view = createView();

    syncVideoViewAttachment(state, view, firstEngine);
    syncVideoViewAttachment(state, view, secondEngine);

    expect(view.attachEngine).toHaveBeenNthCalledWith(1, firstEngine);
    expect(view.detachEngine).toHaveBeenCalledTimes(1);
    expect(view.attachEngine).toHaveBeenNthCalledWith(2, secondEngine);
    expect(state.view).toBe(view);
    expect(state.engine).toBe(secondEngine);
  });

  it('does not reattach when view and engine are unchanged', () => {
    const state = createVideoViewAttachmentState<Engine>();
    const view = createView();

    syncVideoViewAttachment(state, view, firstEngine);
    syncVideoViewAttachment(state, view, firstEngine);

    expect(view.attachEngine).toHaveBeenCalledTimes(1);
    expect(view.detachEngine).toHaveBeenCalledTimes(0);
  });
});
