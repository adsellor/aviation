#include <jni.h>

#include "AviationRecorderOnLoad.hpp"

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return margelo::nitro::aviation::recorder::initialize(vm);
}
