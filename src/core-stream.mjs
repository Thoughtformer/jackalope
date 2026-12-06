import {spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';

// Implemented against installed hc 0.1.21's documented wire format.
export const kind={DATA:0,CREDIT:1,CLOSE:2,RESIZE:3,FOCUS:4,FACTS:5,AUTOMATIC_INPUT:6};
export function frame(channel,type,payload=Buffer.alloc(0)){
  const body=Buffer.isBuffer(payload)?payload:Buffer.from(payload);
  const header=Buffer.alloc(9);header.writeUInt32LE(channel);header[4]=type;header.writeUInt32LE(body.length,5);
  return Buffer.concat([header,body]);
}
export class CoreStream extends EventEmitter {
  constructor(executable){
    super();this.pending=new Map();this.nextId=1;this.buffer=Buffer.alloc(0);this.framed=false;this.stash=[];this.stopped=false;
    const env={...process.env};delete env.HC_TERMINAL_ID;delete env.JACKALOPE_API_TOKEN;
    this.child=spawn(executable,['connect'],{stdio:['pipe','pipe','pipe'],windowsHide:true,env});
    this.ready=new Promise((resolve,reject)=>{this.helloResolve=resolve;this.helloReject=reject;});
    this.child.stdout.on('data',data=>this.consume(data));
    this.child.on('error',error=>this.fail(error));
    this.child.on('exit',()=>this.fail(new Error('Core transport disconnected')));
    this.child.stderr.on('data',data=>this.emit('diagnostic',data.toString()));
    this.child.stdin.on('error',error=>this.fail(error));
    this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:0,method:'hello',params:{framed:true}})+'\n');
    this.helloTimer=setTimeout(()=>this.fail(new Error('Core handshake timed out')),10000);
  }
  consume(data){
    try{
      this.buffer=Buffer.concat([this.buffer,data]);
      if(!this.framed){
        const end=this.buffer.indexOf(10);if(end<0)return;
        const hello=JSON.parse(this.buffer.subarray(0,end).toString());this.buffer=this.buffer.subarray(end+1);
        if(hello.error||!hello.result?.framed)throw new Error('Framed transport unavailable');
        this.framed=true;clearTimeout(this.helloTimer);this.helloResolve(hello.result);
      }
      while(this.buffer.length>=9){
        const channel=this.buffer.readUInt32LE(0),type=this.buffer[4],length=this.buffer.readUInt32LE(5);
        if(length>16*1024*1024)throw new Error('Core frame exceeds limit');if(this.buffer.length<9+length)return;
        const body=Buffer.from(this.buffer.subarray(9,9+length));this.buffer=this.buffer.subarray(9+length);
        if(channel===0&&type===kind.DATA){
          const response=JSON.parse(body.toString());const pending=this.pending.get(response.id);
          if(pending){this.pending.delete(response.id);clearTimeout(pending.timer);response.error?pending.reject(new Error(response.error.message)):pending.resolve(response.result);}
        }else{const message={channel,type,body};if(this.listenerCount('frame'))this.emit('frame',message);else this.stash.push(message);}
      }
    }catch(error){this.fail(error);}
  }
  async call(method,params){
    await this.ready;if(this.stopped)throw new Error('Core transport is closed');
    const id=this.nextId++;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error(`Core ${method} timed out`));},10000);
      this.pending.set(id,{resolve,reject,timer});this.send(0,kind.DATA,JSON.stringify({jsonrpc:'2.0',id,method,params}));
    });
  }
  send(channel,type,payload){if(this.stopped)throw new Error('Core transport is closed');this.child.stdin.write(frame(channel,type,payload));}
  drain(){for(const message of this.stash.splice(0))this.emit('frame',message);}
  fail(error){
    if(this.stopped)return;this.stopped=true;clearTimeout(this.helloTimer);this.helloReject(error);
    for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error);}this.pending.clear();this.emit('disconnect',error);this.child.kill();
  }
  close(){this.fail(new Error('Viewer detached'));}
}
