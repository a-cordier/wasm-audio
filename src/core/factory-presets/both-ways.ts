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

/** Factory preset session: the insert-order A/B at 96 BPM. One sequels
 * phrase (A minor stabs with air between them) plays two identical
 * monologs; the left track runs DRIVE → VERB (a driven stab into a clean
 * tail), the right one VERB 2 → DRIVE 2 (the tail itself is driven). Desk
 * order is the chain order — drag an effect past its neighbour to flip a
 * track. Stored in the RackSession shape and sanitized on load like any
 * saved preset. */
export const BOTH_WAYS_SESSION: unknown = {
  "version": 1,
  "slotCounter": 8,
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
        "showSends": true
      }
    },
    {
      "id": "slot-2",
      "pluginId": "sequels",
      "name": "SEQUELS",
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
          "bpm": 96,
          "subdivision": 4,
          "swing": 0,
          "gate": 35,
          "direction": 0,
          "loop": true,
          "outputChannel": 0,
          "switchMode": 0,
          "transpose": 0,
          "metronome": false,
          "human": 0
        },
        "patterns": [
          {
            "index": 0,
            "length": 16,
            "steps": [
              {
                "index": 0,
                "note": 45,
                "velocity": 110
              },
              {
                "index": 3,
                "note": 52,
                "velocity": 90
              },
              {
                "index": 6,
                "note": 48,
                "velocity": 100
              },
              {
                "index": 8,
                "note": 45,
                "velocity": 105
              },
              {
                "index": 11,
                "note": 55,
                "velocity": 90
              },
              {
                "index": 14,
                "note": 52,
                "velocity": 95
              }
            ]
          }
        ],
        "activePattern": 0,
        "bank": 0,
        "scale": 0,
        "contour": 1,
        "recordMode": "overdub"
      }
    },
    {
      "id": "slot-3",
      "pluginId": "monolog",
      "name": "MONOLOG",
      "midiChannel": 0,
      "outputChannel": 0,
      "inputDevice": "internal",
      "mixer": {
        "gain": 1,
        "pan": -0.6,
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
        "osc": {
          "mode": {
            "value": 1
          },
          "pulseWidth": {
            "value": 63.5
          },
          "subLevel": {
            "value": 45
          },
          "noiseLevel": {
            "value": 0
          },
          "subWave": {
            "value": 2
          },
          "subOctave": {
            "value": 0
          },
          "detune": {
            "value": 0
          },
          "drift": {
            "value": 0
          }
        },
        "filter": {
          "model": {
            "value": 0
          },
          "cutoff": {
            "value": 52
          },
          "resonance": {
            "value": 45
          },
          "drive": {
            "value": 35
          }
        },
        "ampEnv": {
          "attack": {
            "value": 2
          },
          "decay": {
            "value": 48
          },
          "sustain": {
            "value": 25
          },
          "release": {
            "value": 28
          }
        },
        "filterEnv": {
          "attack": {
            "value": 0
          },
          "decay": {
            "value": 42
          },
          "amount": {
            "value": 85
          },
          "velocity": {
            "value": 40
          }
        },
        "lfo": {
          "mode": {
            "value": 0
          },
          "rate": {
            "value": 15
          },
          "amount": {
            "value": 0
          },
          "destination": {
            "value": 1
          },
          "delay": {
            "value": 0
          },
          "keySync": {
            "value": 127
          },
          "sync": {
            "value": 0
          },
          "div": {
            "value": 4
          }
        },
        "performance": {
          "glide": {
            "value": 0
          },
          "legato": {
            "value": 0
          },
          "accent": {
            "value": 0
          },
          "dirt": {
            "value": 0
          }
        }
      }
    },
    {
      "id": "slot-4",
      "pluginId": "drive",
      "name": "DRIVE",
      "midiChannel": 1,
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
      "insert": "slot-3",
      "row": 0,
      "state": {
        "sat": {
          "drive": {
            "value": 88
          },
          "tone": {
            "value": 80
          },
          "level": {
            "value": 78
          }
        },
        "blend": {
          "mix": {
            "value": 127
          }
        }
      }
    },
    {
      "id": "slot-5",
      "pluginId": "verb",
      "name": "VERB",
      "midiChannel": 2,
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
      "insert": "slot-3",
      "row": 0,
      "state": {
        "tank": {
          "size": {
            "value": 85
          },
          "decay": {
            "value": 92
          },
          "damp": {
            "value": 50
          }
        },
        "blend": {
          "mix": {
            "value": 58
          }
        }
      }
    },
    {
      "id": "slot-6",
      "pluginId": "monolog",
      "name": "MONOLOG 2",
      "midiChannel": 0,
      "outputChannel": 0,
      "inputDevice": "internal",
      "mixer": {
        "gain": 1,
        "pan": 0.6,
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
        "osc": {
          "mode": {
            "value": 1
          },
          "pulseWidth": {
            "value": 63.5
          },
          "subLevel": {
            "value": 45
          },
          "noiseLevel": {
            "value": 0
          },
          "subWave": {
            "value": 2
          },
          "subOctave": {
            "value": 0
          },
          "detune": {
            "value": 0
          },
          "drift": {
            "value": 0
          }
        },
        "filter": {
          "model": {
            "value": 0
          },
          "cutoff": {
            "value": 52
          },
          "resonance": {
            "value": 45
          },
          "drive": {
            "value": 35
          }
        },
        "ampEnv": {
          "attack": {
            "value": 2
          },
          "decay": {
            "value": 48
          },
          "sustain": {
            "value": 25
          },
          "release": {
            "value": 28
          }
        },
        "filterEnv": {
          "attack": {
            "value": 0
          },
          "decay": {
            "value": 42
          },
          "amount": {
            "value": 85
          },
          "velocity": {
            "value": 40
          }
        },
        "lfo": {
          "mode": {
            "value": 0
          },
          "rate": {
            "value": 15
          },
          "amount": {
            "value": 0
          },
          "destination": {
            "value": 1
          },
          "delay": {
            "value": 0
          },
          "keySync": {
            "value": 127
          },
          "sync": {
            "value": 0
          },
          "div": {
            "value": 4
          }
        },
        "performance": {
          "glide": {
            "value": 0
          },
          "legato": {
            "value": 0
          },
          "accent": {
            "value": 0
          },
          "dirt": {
            "value": 0
          }
        }
      }
    },
    {
      "id": "slot-7",
      "pluginId": "verb",
      "name": "VERB 2",
      "midiChannel": 4,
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
      "insert": "slot-6",
      "row": 0,
      "state": {
        "tank": {
          "size": {
            "value": 85
          },
          "decay": {
            "value": 92
          },
          "damp": {
            "value": 50
          }
        },
        "blend": {
          "mix": {
            "value": 58
          }
        }
      }
    },
    {
      "id": "slot-8",
      "pluginId": "drive",
      "name": "DRIVE 2",
      "midiChannel": 5,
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
      "insert": "slot-6",
      "row": 0,
      "state": {
        "sat": {
          "drive": {
            "value": 88
          },
          "tone": {
            "value": 80
          },
          "level": {
            "value": 78
          }
        },
        "blend": {
          "mix": {
            "value": 127
          }
        }
      }
    }
  ],
  "transport": {
    "bpm": 96,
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
