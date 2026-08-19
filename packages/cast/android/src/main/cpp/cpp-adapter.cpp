#include <jni.h>

#include "AviationCastOnLoad.hpp"

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return margelo::nitro::aviation::cast::initialize(vm);
}
