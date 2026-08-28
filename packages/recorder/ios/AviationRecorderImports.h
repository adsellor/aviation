/**
 * AviationRecorderImports.h
 *
 * Imports pure-ObjC classes from the Aviation pod into the AviationRecorder
 * module. Swift here can then use AviationEngineRegistry without
 * `import Aviation`, which fails because the Aviation umbrella header
 * includes C++ .hpp files.
 *
 * CocoaPods auto-includes this header in the AviationRecorder umbrella
 * header because it is listed in source_files and this pod has
 * DEFINES_MODULE = YES.
 */

#import <Aviation/AviationEngineRegistry.h>
#import <Aviation/AviationInterruptionBroadcaster.h>
