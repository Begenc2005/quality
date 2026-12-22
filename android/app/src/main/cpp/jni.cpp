#include <gpu.h>
#include <jni.h>
extern "C" JNIEXPORT jint JNICALL Java_app_safelight_Native_gpuCount(JNIEnv*, jclass) { return ncnn::get_gpu_count(); }
