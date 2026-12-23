import {portalStem} from './portalScore.js'
for(const exit of [false,true]){
  const channels=portalStem(exit)
  self.postMessage({exit,channels},channels.map(c=>c.buffer))
}
