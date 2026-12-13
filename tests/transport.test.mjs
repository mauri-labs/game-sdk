import test from 'node:test';
import assert from 'node:assert/strict';
import { WireCodec } from '@mauri-labs/multiplayer-sdk/match';
import { createMultiplayer } from '../sdk/multiplayer.js';

for (const protocol of ['arena.protobuf.v1', 'arena.json.v1']) {
  test('Game SDK exchanges match state and input over ' + protocol, async () => {
    const original = globalThis.WebSocket;
    let socket, offered, view;
    const sent = [];
    const server = new WireCodec();
    const binary = protocol === 'arena.protobuf.v1';
    globalThis.WebSocket = class {
      static OPEN = 1;
      readyState = 1;
      protocol = protocol;
      constructor(_url, protocols) {
        socket = this;
        offered = protocols;
      }
      send(data) {
        assert.equal(typeof data === 'string', !binary);
        sent.push(binary ? server.decode(data) : JSON.parse(data));
      }
      close() {}
    };
    let match;
    try {
      const mp = createMultiplayer({game:'quiz'});
      match = mp.connectMatch({
        context:{matchId:'m',ticket:'test',role:0,wsUrl:'wss://example.org/ws/m'},
        onState: value => { view = value; },
      });
      await Promise.resolve();
      assert.deepEqual(offered.slice(0,2), ['arena.protobuf.v1','arena.json.v1']);
      socket.onopen();
      assert.equal(sent[0].type,'auth');
      const deliver = async frame => {
        const data = binary ? server.encode(frame).slice().buffer : JSON.stringify(frame);
        await socket.onmessage({data});
        return data.byteLength;
      };
      if (binary) await deliver({
        type:'schema', matchId:'m', release:'test',
        wireSchema:{
          Input:{answer:[1,'uint32']}, View:{time:[1,'uint32']},
          Round:{round:[1,'uint32']}, Result:{score:[1,'uint32[]']},
        },
      });
      const state = {type:'state',matchId:'m',ack:0,view:{round:2,time:30}};
      const full = await deliver(state);
      assert.equal(view.round,2);
      const delta = await deliver({...state,view:{round:2,time:29}});
      if (binary) assert.ok(delta < full);
      assert.equal(view.time,29);
      assert.equal(view.round,2);
      assert.equal(match.sendInput({answer:3}),true);
      assert.equal(sent.at(-1).payload.answer,3);
    } finally {
      match?.dispose();
      globalThis.WebSocket = original;
    }
  });
}
