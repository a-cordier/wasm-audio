/*
 * Copyright (C) 2020 Antoine CORDIER
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *         http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/** Factory preset session: the Amen break at 138 BPM. RUDIMENT plays a
 * four-bar pattern of it on BEATNIK's AMEN kit, whose nine voices are single
 * hits cut from the break (public/samples/amen/CREDITS.md). Stored in the
 * RackSession shape and sanitized on load like any saved preset. */
export const AMEN_SESSION: unknown = {
  "version": 1,
  "slotCounter": 3,
  "slots": [
    {
      "id": "slot-1",
      "pluginId": "console",
      "name": "CONSOLE",
      "midiChannel": "omni",
      "outputChannel": 0,
      "inputDevice": "internal",
      "collapsed": false,
      "sync": false,
      "hwPort": null,
      "row": 0,
      "state": {
        "showEq": true,
        "showSends": true,
        "master": {
          "gain": 1,
          "mute": false,
          "eq": {
            "low": 0,
            "mid": 0,
            "midFreq": 1000,
            "high": 0
          }
        }
      }
    },
    {
      "id": "slot-2",
      "pluginId": "rudiment",
      "name": "RUDIMENT",
      "midiChannel": "omni",
      "outputChannel": 0,
      "inputDevice": "internal",
      "collapsed": false,
      "sync": true,
      "hwPort": null,
      "row": 0,
      "state": {
        "version": 1,
        "config": {
          "bpm": 138,
          "subdivision": 4,
          "swing": 12,
          "gate": 50,
          "outputChannel": 0,
          "switchMode": 0,
          "metronome": false,
          "human": 0,
          "laneNotes": [
            36,
            38,
            39,
            37,
            42,
            46,
            43,
            45,
            47,
            51,
            49
          ],
          "laneMutes": [
            false,
            false,
            false,
            false,
            false,
            false,
            false,
            false,
            false,
            false,
            false
          ],
          "laneLabels": [
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            ""
          ]
        },
        "patterns": [
          {
            "index": 0,
            "length": 64,
            "hits": [
              {
                "lane": 0,
                "index": 0,
                "velocity": 127
              },
              {
                "lane": 0,
                "index": 2,
                "velocity": 100
              },
              {
                "lane": 0,
                "index": 10,
                "velocity": 127
              },
              {
                "lane": 0,
                "index": 11,
                "velocity": 100
              },
              {
                "lane": 0,
                "index": 16,
                "velocity": 127
              },
              {
                "lane": 0,
                "index": 18,
                "velocity": 100
              },
              {
                "lane": 0,
                "index": 26,
                "velocity": 127
              },
              {
                "lane": 0,
                "index": 27,
                "velocity": 100
              },
              {
                "lane": 0,
                "index": 32,
                "velocity": 127
              },
              {
                "lane": 0,
                "index": 34,
                "velocity": 100
              },
              {
                "lane": 0,
                "index": 42,
                "velocity": 127
              },
              {
                "lane": 0,
                "index": 50,
                "velocity": 127
              },
              {
                "lane": 0,
                "index": 51,
                "velocity": 100
              },
              {
                "lane": 0,
                "index": 58,
                "velocity": 127
              },
              {
                "lane": 1,
                "index": 4,
                "velocity": 127
              },
              {
                "lane": 1,
                "index": 12,
                "velocity": 127
              },
              {
                "lane": 1,
                "index": 20,
                "velocity": 127
              },
              {
                "lane": 1,
                "index": 28,
                "velocity": 127
              },
              {
                "lane": 1,
                "index": 36,
                "velocity": 127
              },
              {
                "lane": 1,
                "index": 46,
                "velocity": 127
              },
              {
                "lane": 1,
                "index": 52,
                "velocity": 127
              },
              {
                "lane": 1,
                "index": 62,
                "velocity": 127
              },
              {
                "lane": 2,
                "index": 7,
                "velocity": 100
              },
              {
                "lane": 2,
                "index": 9,
                "velocity": 100
              },
              {
                "lane": 2,
                "index": 15,
                "velocity": 100
              },
              {
                "lane": 2,
                "index": 23,
                "velocity": 100
              },
              {
                "lane": 2,
                "index": 25,
                "velocity": 100
              },
              {
                "lane": 2,
                "index": 31,
                "velocity": 100
              },
              {
                "lane": 2,
                "index": 39,
                "velocity": 100
              },
              {
                "lane": 2,
                "index": 41,
                "velocity": 100
              },
              {
                "lane": 2,
                "index": 49,
                "velocity": 100
              },
              {
                "lane": 2,
                "index": 55,
                "velocity": 100
              },
              {
                "lane": 2,
                "index": 57,
                "velocity": 100
              },
              {
                "lane": 4,
                "index": 0,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 4,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 8,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 12,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 16,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 20,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 24,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 28,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 32,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 36,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 40,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 44,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 48,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 52,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 56,
                "velocity": 127
              },
              {
                "lane": 4,
                "index": 60,
                "velocity": 127
              },
              {
                "lane": 9,
                "index": 2,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 6,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 10,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 14,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 18,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 22,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 26,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 30,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 34,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 38,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 42,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 46,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 50,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 54,
                "velocity": 100
              },
              {
                "lane": 9,
                "index": 62,
                "velocity": 100
              },
              {
                "lane": 10,
                "index": 58,
                "velocity": 127
              }
            ]
          }
        ],
        "activePattern": 0,
        "bank": 0,
        "recordMode": "overdub"
      }
    },
    {
      "id": "slot-3",
      "pluginId": "beatnik",
      "name": "BEATNIK",
      "midiChannel": 0,
      "outputChannel": 0,
      "inputDevice": "internal",
      "mixer": {
        "gain": 1,
        "pan": 0,
        "mute": false,
        "solo": false,
        "eq": {
          "low": 0,
          "mid": 0,
          "midFreq": 1000,
          "high": 0
        },
        "sends": {}
      },
      "collapsed": false,
      "sync": false,
      "hwPort": null,
      "row": 0,
      "state": {
        "kick": {
          "tune": {
            "value": 40
          },
          "punch": {
            "value": 70
          },
          "decay": {
            "value": 65
          },
          "level": {
            "value": 100
          },
          "drive": {
            "value": 0
          },
          "note": {
            "value": 36
          },
          "route": {
            "value": 0
          },
          "smpTune": {
            "value": 64
          },
          "smpDecay": {
            "value": 127
          },
          "smpLevel": {
            "value": 100
          }
        },
        "snare": {
          "tune": {
            "value": 50
          },
          "snap": {
            "value": 70
          },
          "decay": {
            "value": 55
          },
          "level": {
            "value": 100
          },
          "note": {
            "value": 38
          },
          "route": {
            "value": 0
          },
          "smpTune": {
            "value": 64
          },
          "smpDecay": {
            "value": 127
          },
          "smpLevel": {
            "value": 100
          }
        },
        "clap": {
          "tone": {
            "value": 60
          },
          "decay": {
            "value": 50
          },
          "level": {
            "value": 100
          },
          "note": {
            "value": 39
          },
          "route": {
            "value": 0
          },
          "smpTune": {
            "value": 64
          },
          "smpDecay": {
            "value": 127
          },
          "smpLevel": {
            "value": 100
          }
        },
        "hats": {
          "tone": {
            "value": 64
          },
          "chDecay": {
            "value": 40
          },
          "chLevel": {
            "value": 90
          },
          "ohDecay": {
            "value": 60
          },
          "ohLevel": {
            "value": 90
          },
          "chNote": {
            "value": 42
          },
          "ohNote": {
            "value": 46
          },
          "ohTone": {
            "value": 64
          },
          "chRoute": {
            "value": 0
          },
          "ohRoute": {
            "value": 0
          },
          "chSmpTune": {
            "value": 64
          },
          "chSmpDecay": {
            "value": 127
          },
          "chSmpLevel": {
            "value": 100
          },
          "ohSmpTune": {
            "value": 64
          },
          "ohSmpDecay": {
            "value": 127
          },
          "ohSmpLevel": {
            "value": 100
          }
        },
        "tom": {
          "tune": {
            "value": 60
          },
          "decay": {
            "value": 60
          },
          "level": {
            "value": 95
          },
          "note": {
            "value": 45
          },
          "route": {
            "value": 0
          },
          "smpTune": {
            "value": 64
          },
          "smpDecay": {
            "value": 127
          },
          "smpLevel": {
            "value": 80
          }
        },
        "rim": {
          "tune": {
            "value": 50
          },
          "decay": {
            "value": 40
          },
          "level": {
            "value": 95
          },
          "note": {
            "value": 37
          },
          "route": {
            "value": 0
          },
          "smpTune": {
            "value": 64
          },
          "smpDecay": {
            "value": 127
          },
          "smpLevel": {
            "value": 100
          }
        },
        "ride": {
          "tone": {
            "value": 64
          },
          "decay": {
            "value": 55
          },
          "level": {
            "value": 85
          },
          "note": {
            "value": 51
          },
          "route": {
            "value": 0
          },
          "smpTune": {
            "value": 64
          },
          "smpDecay": {
            "value": 127
          },
          "smpLevel": {
            "value": 100
          }
        },
        "crash": {
          "tone": {
            "value": 64
          },
          "decay": {
            "value": 60
          },
          "level": {
            "value": 90
          },
          "note": {
            "value": 49
          },
          "route": {
            "value": 0
          },
          "smpTune": {
            "value": 64
          },
          "smpDecay": {
            "value": 127
          },
          "smpLevel": {
            "value": 76
          }
        },
        "out": {
          "accent": {
            "value": 100
          }
        },
        "samples": {
          "pool": [],
          "voices": {
            "kick": {
              "id": "6020fcb368b3ae86ab92c907e1f541cd231d6914e6791b55cf4a9f1766fc9724",
              "name": "KICK 1"
            },
            "snare": {
              "id": "325db5506b687a2d00951d78a84e5b52e6dfa43af4d33bd02f03fa9df243c1ff",
              "name": "SNARE 1"
            },
            "clap": {
              "id": "ee2498f0f74e0ba4b5a9ad5c25c2f1efdb4b0a7c981d8fdaf1e25b69afe5f33d",
              "name": "SEMI S1"
            },
            "ch": {
              "id": "adaab7ecd67e68e545f937a95574040775af1a51d4518edfa0cedd4223b0ae14",
              "name": "HAT 1"
            },
            "oh": {
              "id": "ed8c5172614789655b527776462095f70db7bfee0dcee43700b78ea363d65716",
              "name": "OPEN"
            },
            "tom": {
              "id": "87d8a8194a16f6b6b9a727f03d6411cc9e169e5f937bdc9691841052363519d5",
              "name": "STAB"
            },
            "rim": {
              "id": "3355e53008f286e2e4aaddaa851b3c04721d0019661395aa3de1617b2328b7fa",
              "name": "SEMI S3"
            },
            "ride": {
              "id": "eab054d33daddaa6cef765c02733cf7892a4b9fd2c3b8b9f741a4c52b94d3ad4",
              "name": "HAT 3"
            },
            "crash": {
              "id": "e2021796058df54daa09e4c0fa7a574e18efe704fa21a42255b27f4f29eeabc9",
              "name": "CRASH"
            }
          }
        }
      }
    }
  ],
  "transport": {
    "bpm": 138,
    "clockOut": false
  },
  "mixer": {
    "master": 0.8,
    "click": 0.8
  },
  "midi": {
    "disabledInputs": [],
    "disabledOutputs": []
  }
};
