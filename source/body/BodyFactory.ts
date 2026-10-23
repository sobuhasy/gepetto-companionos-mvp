import type { RobotBody } from './RobotBody';
import { NativeBody } from './NativeBody';

export type BodyBackend = 'native' | 'native-pico' | "vtube" | "pico" | "hybrid";

export function toBodyBackend(value: unknown): BodyBackend {
    return value === 'vtube' || value === 'pico' || value === 'hybrid' || value === 'native-pico'
        ? value : 'native';
}

export function createRobotBody(backend: BodyBackend = 'native'): RobotBody {
    if (backend === 'native') return new NativeBody();
    try {
        // Keep native desktop startup independent of optional native drivers.
        if (backend === 'native-pico' || backend === 'pico') {
            const { PicoBody } = require('./PicoBody') as typeof import('./PicoBody');
            if (backend === 'pico') return new PicoBody();
            const { HybridBody } = require('./HybridBody') as typeof import('./HybridBody');
            return new HybridBody([new NativeBody(), new PicoBody()]);
        }
        const { VTubeBody } = require('./VTubeBody') as typeof import('./VTubeBody');
        if (backend === 'hybrid') {
            const { PicoBody } = require('./PicoBody') as typeof import('./PicoBody');
            const { HybridBody } = require('./HybridBody') as typeof import('./HybridBody');
            return new HybridBody([new VTubeBody(), new PicoBody()]);
        }
        return new VTubeBody();
    } catch {
        throw new Error('This optional avatar backend is unavailable. Use the native Live2D companion or install its documented device dependencies.');
    }
}
