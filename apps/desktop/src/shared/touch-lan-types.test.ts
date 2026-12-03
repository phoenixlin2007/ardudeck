import { describe, it, expect } from 'vitest';
import { parseTouchLanCommand } from './touch-lan-types';

describe('parseTouchLanCommand', () => {
  it('parses valid waypoint and mission commands', () => {
    expect(parseTouchLanCommand(JSON.stringify({ type: 'addWaypoint', lat: 25.03, lon: 121.56, alt: 30 }))).toEqual({
      type: 'addWaypoint',
      lat: 25.03,
      lon: 121.56,
      alt: 30,
    });
    expect(parseTouchLanCommand(JSON.stringify({ type: 'removeWaypoint', seq: 2 }))).toEqual({
      type: 'removeWaypoint',
      seq: 2,
    });
    expect(parseTouchLanCommand(JSON.stringify({ type: 'reorderWaypoints', fromSeq: 2, toSeq: 1 }))).toEqual({
      type: 'reorderWaypoints',
      fromSeq: 2,
      toSeq: 1,
    });
    expect(parseTouchLanCommand(JSON.stringify({ type: 'clearMission' }))).toEqual({ type: 'clearMission' });
    expect(parseTouchLanCommand(JSON.stringify({ type: 'undo' }))).toEqual({ type: 'undo' });
    expect(parseTouchLanCommand(JSON.stringify({ type: 'redo' }))).toEqual({ type: 'redo' });
    expect(parseTouchLanCommand(JSON.stringify({ type: 'uploadMission', reqId: 'r1' }))).toEqual({
      type: 'uploadMission',
      reqId: 'r1',
    });
    expect(parseTouchLanCommand(JSON.stringify({ type: 'fetchMission', reqId: 'r2' }))).toEqual({
      type: 'fetchMission',
      reqId: 'r2',
    });
    expect(parseTouchLanCommand(JSON.stringify({ type: 'autoTakeoffRtl', defaultAltitudeM: 40 }))).toEqual({
      type: 'autoTakeoffRtl',
      defaultAltitudeM: 40,
    });
  });

  it('rejects malformed, unknown, or non-finite payloads', () => {
    expect(parseTouchLanCommand('not json')).toBeNull();
    expect(parseTouchLanCommand('{}')).toBeNull();
    expect(parseTouchLanCommand(JSON.stringify({ type: 'unknownOp' }))).toBeNull();
    expect(parseTouchLanCommand(JSON.stringify({ type: 'addWaypoint', lat: '25', lon: 121, alt: 30 }))).toBeNull();
    expect(parseTouchLanCommand(JSON.stringify({ type: 'uploadMission', reqId: '' }))).toBeNull();
    expect(parseTouchLanCommand(JSON.stringify({ type: 'insertMissionItems', items: 'bad' }))).toBeNull();
  });
});
